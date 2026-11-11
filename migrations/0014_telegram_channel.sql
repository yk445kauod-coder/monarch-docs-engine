-- Monarch M14: open the Telegram channel door.
--
-- `telegram_enabled` was added by 0009 but left false on every plan, so the
-- channel could be wired but not turned on. Mirror `whatsapp_enabled`: the paid
-- tiers get the channel, Free does not. Additive and idempotent.

update plans set telegram_enabled = whatsapp_enabled
where id in ('pro', 'agency');

update plans set telegram_enabled = false where id = 'free';
