
import { GoogleGenAI, GenerateContentResponse } from "@google/genai";

const API_KEY = process.env.API_KEY || '';

export const transcribeAudio = async (
  base64Data: string,
  mimeType: string,
  onProgress?: (message: string) => void
): Promise<string> => {
  if (!API_KEY) {
    throw new Error("API Key is missing. Please ensure process.env.API_KEY is configured.");
  }

  const ai = new GoogleGenAI({ apiKey: API_KEY });

  const prompt = `
    請將提供的音檔轉換為逐字稿，並遵守以下規則：
    1. 支援英文和繁體中文（Traditional Chinese）。
    2. 如果有多種語言，請提供流暢的混合逐字稿。
    3. 針對中文內容，必須使用「繁體中文」輸出。
    4. **說話者標註規則**：請辨識不同的說話者，並以英文字母標註（如：A: ..., B: ..., C: ...）。
    5. **嚴禁使用性別、職業或任何主觀名稱來標註說話者**。
    6. 格式要清晰，每個說話者的段落之間請換行。
    7. 僅輸出逐字稿內容，不要包含任何自我介紹或解釋性文字。
  `;

  try {
    const response: GenerateContentResponse = await ai.models.generateContent({
      model: 'gemini-3-flash-preview',
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: mimeType,
              data: base64Data,
            },
          },
          { text: prompt },
        ],
      },
    });

    const resultText = response.text;
    if (!resultText) {
      throw new Error("回傳了空內容。");
    }

    return resultText;
  } catch (error: any) {
    console.error("Error:", error);
    throw new Error(error.message || "逐字稿生成失敗。");
  }
};
