
import { GoogleGenAI, Type } from "@google/genai";
import type { Quotation, QuoteItem } from "../types";

const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });

export const generateQuotationData = async (prompt: string, currentQuote: Quotation): Promise<Partial<Quotation>> => {
  const targetLang = currentQuote.documentLanguage === 'ar' ? 'Arabic' : 'English';
  
  const response = await ai.models.generateContent({
    model: 'gemini-3-flash-preview',
    contents: `
      Generate a professional quotation in ${targetLang} based on this description: "${prompt}".
      The response must be in JSON format.
      Ensure the prices are realistic.
      Include a Unit of Measure (uom) for each item (e.g., pcs, units, hrs, sqm).
      Optionally include a short per-item note (itemNote) if applicable.
      The title, item descriptions, paymentTerms, and notes MUST be in ${targetLang}.
    `,
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          items: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                description: { type: Type.STRING },
                quantity: { type: Type.NUMBER },
                unitPrice: { type: Type.NUMBER },
                uom: { type: Type.STRING },
                itemNote: { type: Type.STRING }
              },
              required: ["description", "quantity", "unitPrice", "uom"]
            }
          },
          notes: { type: Type.STRING },
          paymentTerms: { type: Type.STRING },
          currency: { type: Type.STRING }
        },
        required: ["title", "items", "currency"]
      }
    }
  });

  try {
    const data = JSON.parse(response.text ?? '{}');
    const itemsWithIds = data.items.map((item: any) => ({
      ...item,
      id: Math.random().toString(36).substr(2, 9),
      total: item.quantity * item.unitPrice
    }));

    return {
      title: data.title,
      items: itemsWithIds,
      notes: data.notes,
      paymentTerms: data.paymentTerms,
      currency: data.currency
    };
  } catch (error) {
    console.error("Failed to parse Gemini response", error);
    throw new Error(currentQuote.documentLanguage === 'ar' ? "حدث خطأ أثناء معالجة البيانات من الذكاء الاصطناعي" : "Error processing data from AI");
  }
};
