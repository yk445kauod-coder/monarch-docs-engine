/**
 * The Durable Object that owns one crawl.
 *
 * A crawl outlives a single Worker request — politeness means waiting between
 * pages, and a site can take minutes. A Durable Object gives us one actor per
 * job: it holds the state between alarms, runs one batch at a time, and writes
 * the finished model to Postgres.
 *
 * State lives in the object's SQLite storage rather than memory, because the
 * object can be evicted between alarms and must resume exactly where it left
 * off.
 */
import {
  createCrawl,
  crawlStatus,
  DEFAULT_BUDGET,
  extractEntities,
  defaultAgentProviders,
  chainAgentProvider,
  type CrawlState,
  type CrawlBudget,
} from '@monarch/engine';
import type { Env } from '../db.js';
import { runBatch } from './job.js';
import { renderWithBrowser } from './render.js';

interface PersistedState {
  orgId: string;
  jobId: string;
  crawl: SerializedCrawl;
  budget: CrawlBudget;
  done: boolean;
  pagesAi: number;
}

/** `CrawlState` with its `Set` flattened for storage. */
interface SerializedCrawl {
  seedUrls: string[];
  frontier: CrawlState['frontier'];
  visited: string[];
  pages: CrawlState['pages'];
  blocked: boolean;
  errors: string[];
}

const serialize = (crawl: CrawlState): SerializedCrawl => ({
  seedUrls: crawl.seedUrls,
  frontier: crawl.frontier,
  visited: [...crawl.visited],
  pages: crawl.pages,
  blocked: crawl.blocked,
  errors: crawl.errors,
});

const deserialize = (saved: SerializedCrawl, budget: CrawlBudget): CrawlState => ({
  seedUrls: saved.seedUrls,
  budget,
  frontier: saved.frontier,
  visited: new Set(saved.visited),
  pages: saved.pages,
  blocked: saved.blocked,
  errors: saved.errors,
});

const KEY = 'crawl';

export class ScoutJob {
  private state: DurableObjectState;
  private env: Env;

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    this.env = env;
  }

  /** Seed a new crawl and schedule the first batch. */
  async start(orgId: string, jobId: string, seedUrls: string[], budget: CrawlBudget = DEFAULT_BUDGET): Promise<void> {
    const crawl = createCrawl(seedUrls, budget);
    const persisted: PersistedState = {
      orgId,
      jobId,
      crawl: serialize(crawl),
      budget,
      done: false,
      pagesAi: 0,
    };
    await this.state.storage.put(KEY, persisted);
    await this.state.storage.setAlarm(Date.now());
  }

  /** Progress for the API to poll. */
  async status(): Promise<{ done: boolean; pages: number; visited: number; blocked: boolean }> {
    const persisted = await this.state.storage.get<PersistedState>(KEY);
    if (!persisted) return { done: true, pages: 0, visited: 0, blocked: false };
    return {
      done: persisted.done,
      pages: persisted.crawl.pages.length,
      visited: persisted.crawl.visited.length,
      blocked: persisted.crawl.blocked,
    };
  }

  /**
   * The Durable Object's HTTP door. `POST /start` begins a crawl; anything
   * else reports status. The API Worker calls this rather than `start()`
   * directly, because a Durable Object method is not reachable across isolates.
   */
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.endsWith('/start') && request.method === 'POST') {
      const body = (await request.json()) as {
        orgId: string;
        jobId: string;
        seedUrls: string[];
        budget?: CrawlBudget;
      };
      await this.start(body.orgId, body.jobId, body.seedUrls, body.budget ?? DEFAULT_BUDGET);
      return Response.json({ ok: true });
    }
    return Response.json(await this.status());
  }

  /** Run one batch, persist, and either reschedule or finish. */
  async alarm(): Promise<void> {
    const persisted = await this.state.storage.get<PersistedState>(KEY);
    if (!persisted || persisted.done) return;

    const crawl = deserialize(persisted.crawl, persisted.budget);

    const { state: next } = await runBatch(crawl, {
      fetchImpl: fetch,
      maxPagesPerBatch: 5,
      robots: null,
      browser: renderWithBrowser(this.env.BROWSER, persisted.budget.timeoutMs),
    });

    const status = crawlStatus(next);
    const updated: PersistedState = { ...persisted, crawl: serialize(next), done: status.done };
    await this.state.storage.put(KEY, updated);

    if (status.done) {
      await this.finish(updated);
    } else {
      await this.state.storage.setAlarm(Date.now() + persisted.budget.delayMs);
    }
  }

  /** Persist the finished model to Postgres so the API can read it. */
  private async finish(persisted: PersistedState): Promise<void> {
    if (!this.env.NEON_DATABASE_URL) return;
    const { db } = await import('../db.js');
    const { savePages, saveEntities, updateJob } = await import('./store.js');
    const sql = db(this.env, persisted.orgId);
    const crawl = deserialize(persisted.crawl, persisted.budget);
    await savePages(sql, persisted.orgId, persisted.jobId, crawl.pages);

    // Entities are the point of the crawl; extraction is best-effort. With no
    // provider configured we still persist the pages, just with no entities.
    let usedAi = 0;
    const providers = defaultAgentProviders(this.env);
    if (providers.length > 0 && crawl.pages.length > 0) {
      try {
        const provider = chainAgentProvider(providers, (name, error) =>
          console.warn('scout:extract', name, String(error)),
        );
        const { entities, relations, usedAi: used } = await extractEntities(
          provider,
          crawl.pages,
          persisted.budget.maxAiPages,
        );
        usedAi = used;
        await saveEntities(sql, persisted.orgId, persisted.jobId, entities, relations);
      } catch (error) {
        console.warn('scout:extract failed', String(error));
      }
    }

    await updateJob(sql, persisted.jobId, {
      status: crawl.blocked ? 'blocked' : 'done',
      pagesDone: crawl.pages.length,
      pagesAi: usedAi,
      error: crawl.errors.length > 0 ? crawl.errors.join(' | ').slice(0, 500) : null,
      finishedAt: new Date().toISOString(),
    });
  }
}
