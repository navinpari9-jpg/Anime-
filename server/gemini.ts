import { GoogleGenAI } from '@google/genai';
import { Router } from 'express';

const MODEL_NAME = 'gemini-4-hydrogen';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

interface IncomingMessage {
  role: 'user' | 'model';
  content: string;
}

export const aiRouter = Router();

aiRouter.post('/chat', async (req, res) => {
  const body = req.body as {
    messages?: unknown;
    spoilerFree?: unknown;
    contextTitle?: unknown;
  };

  if (!Array.isArray(body?.messages) || body.messages.length === 0) {
    res.status(400).json({ error: 'Please provide at least one message.' });
    return;
  }

  const sanitizedMessages: IncomingMessage[] = [];
  for (const item of body.messages.slice(-16)) {
    if (
      item &&
      typeof item === 'object' &&
      ('role' in item) &&
      ('content' in item) &&
      typeof item.content === 'string' &&
      item.content.trim().length > 0
    ) {
      sanitizedMessages.push({
        role: item.role === 'model' ? 'model' : 'user',
        content: item.content.trim().slice(0, 4000),
      });
    }
  }

  // Ensure history starts with a user turn and ends with a user turn (required by Gemini)
  while (sanitizedMessages.length > 0 && sanitizedMessages[0].role !== 'user') {
    sanitizedMessages.shift();
  }
  if (sanitizedMessages.length === 0 || sanitizedMessages[sanitizedMessages.length - 1].role !== 'user') {
    res.status(400).json({ error: 'The latest message must be a non-empty user prompt.' });
    return;
  }

  const spoilerFree = body.spoilerFree !== false;
  const contextTitle =
    typeof body.contextTitle === 'string' ? body.contextTitle.trim().slice(0, 140) : '';

  const systemInstruction = [
    'You are ANIME AI, the resident anime curator, lore archivist, and recommendation specialist for ANIMEVERSE.',
    'Style: sharp, editorial, warm, well-structured, and deeply knowledgeable about Japanese animation, studios, directors, themes, and characters.',
    spoilerFree
      ? 'CRITICAL RULE: Spoiler-Free Mode is ACTIVE. Never reveal major plot twists, character deaths, hidden betrayals, or late-arc endings. Describe premises, tone, themes, and early-episode hooks only.'
      : 'Spoiler Mode is unlocked by the user. You may discuss full plot arcs, twists, and endings clearly when relevant.',
    contextTitle
      ? `The user opened this conversation while exploring "${contextTitle}". Keep this title/character in mind when answering.`
      : '',
    'Formatting guidelines:',
    '- Use clear headings (##) or concise bullet lists when recommending multiple anime.',
    '- When recommending titles, include the title, release year, primary genres, studio (if known), and 1-2 sentences on why it matches the request.',
    '- Never fabricate anime titles or fake ratings. Keep answers focused, engaging, and easy to scan.',
  ]
    .filter(Boolean)
    .join('\n');

  let ai: GoogleGenAI;
  try {
    ai = getGeminiClient();
  } catch (err) {
    res.status(503).json({
      error:
        err instanceof Error
          ? err.message
          : 'ANIME AI is currently unavailable. Please verify GEMINI_API_KEY in Settings > Secrets.',
    });
    return;
  }

  const contents = sanitizedMessages.map((m) => ({
    role: m.role,
    parts: [{ text: m.content }],
  }));

  // Stream response via Server-Sent Events
  let clientClosed = false;
  res.on('close', () => {
    clientClosed = true;
  });

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const sendEvent = (payload: Record<string, unknown>) => {
    if (!clientClosed && !res.writableEnded) {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    }
  };

  try {
    const stream = await ai.models.generateContentStream({
      model: MODEL_NAME,
      contents,
      config: {
        systemInstruction,
      },
    });

    for await (const chunk of stream) {
      if (clientClosed) break;
      const text = chunk.text;
      if (text) {
        sendEvent({ text });
      }
    }

    sendEvent({ done: true });
    if (!res.writableEnded) {
      res.end();
    }
  } catch (err) {
    if (clientClosed) return;
    const rawMsg = err instanceof Error ? err.message : 'ANIME AI failed to respond.';
    const friendlyMsg =
      rawMsg.includes('API_KEY_INVALID') || rawMsg.includes('PERMISSION_DENIED')
        ? 'The Gemini API key appears invalid or lacks permission. Please verify it in Settings > Secrets.'
        : rawMsg.includes('RESOURCE_EXHAUSTED')
          ? 'ANIME AI has temporarily hit its rate quota. Please try again in a moment.'
          : rawMsg.includes('NOT_FOUND')
            ? 'The configured Gemini model could not be reached. Please try again later.'
            : rawMsg;

    sendEvent({ error: friendlyMsg });
    if (!res.writableEnded) {
      res.end();
    }
  }
});
