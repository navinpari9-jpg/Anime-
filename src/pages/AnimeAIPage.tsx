import React, { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { RotateCcw, Send, ShieldCheck, ShieldOff, Square } from 'lucide-react';
import { MarkdownContent } from '../components/MarkdownContent';
import { useAuth } from '../context/AuthContext';
import { ARTWORK } from '../lib/assets';
import { api } from '../services/api';
import type { ChatMessage } from '../types/anime';

const STARTER_PROMPTS = [
  'Recommend 5 gripping psychological thrillers similar to Monster and Death Note',
  'Give me a spoiler-free guide to the story and tone of Sousou no Frieren',
  'Suggest high-animation dark fantasy anime with unforgettable soundtracks',
  'Compare the leadership styles of Monkey D. Luffy and Naruto Uzumaki without major spoilers',
];

export function AnimeAIPage() {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const contextTitle = searchParams.get('title') || '';

  const [spoilerFree, setSpoilerFree] = useState<boolean>(
    user?.preferences?.spoilerFreeAI !== false
  );
  const userToggledSpoilerRef = useRef(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const bottomRef = useRef<HTMLDivElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!userToggledSpoilerRef.current && user?.preferences) {
      setSpoilerFree(user.preferences.spoilerFreeAI !== false);
    }
  }, [user?.preferences?.spoilerFreeAI]);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streaming]);

  const stopStream = () => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
  };

  const sendMessage = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || streaming) return;

    setError(null);
    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: trimmed,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    const assistantId = `m-${Date.now() + 1}`;
    const placeholderMsg: ChatMessage = {
      id: assistantId,
      role: 'model',
      content: '',
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    const nextHistory = [...messages, userMsg];
    setMessages([...nextHistory, placeholderMsg]);
    setInput('');
    setStreaming(true);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      await api.streamAnimeAI(
        {
          messages: nextHistory.map((m) => ({ role: m.role, content: m.content })),
          spoilerFree,
          contextTitle: contextTitle || undefined,
        },
        (chunk) => {
          setMessages((prev) =>
            prev.map((msg) =>
              msg.id === assistantId ? { ...msg, content: msg.content + chunk } : msg
            )
          );
        },
        controller.signal
      );
      setMessages((prev) =>
        prev.filter((m) => m.id !== assistantId || m.content.trim().length > 0)
      );
    } catch (err) {
      const isAbort =
        (err instanceof DOMException && err.name === 'AbortError') ||
        (err instanceof Error && err.name === 'AbortError');
      if (!isAbort) {
        const msg = err instanceof Error ? err.message : 'ANIME AI encountered an error.';
        setError(msg);
      }
      setMessages((prev) => prev.filter((m) => m.id !== assistantId || m.content.length > 0));
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      setStreaming(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    sendMessage(input);
  };

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-10 sm:px-6 lg:px-10">
      {/* Compact Editorial Studio Header */}
      <div className="relative overflow-hidden rounded-lg border border-[#252525] bg-[#111111]">
        <img
          src={ARTWORK.aiArchive}
          alt="Obsidian anime archive hall"
          className="absolute inset-0 h-full w-full object-cover object-center opacity-40"
        />
        <div className="absolute inset-0 bg-gradient-to-r from-[#080808] via-[#080808]/85 to-[#080808]/40" />

        <div className="relative flex flex-col justify-between gap-6 p-6 sm:p-8 lg:flex-row lg:items-end">
          <div className="max-w-2xl">
            <p className="font-mono text-xs uppercase tracking-[0.16em] text-[#E50914]">
              Gemini Intelligence
            </p>
            <h1 className="mt-2 font-display text-3xl font-bold text-white sm:text-4xl">
              ANIME AI
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-[#D4D4D8]">
              Your personal anime curator and lore guide. Ask for tailored recommendations,
              genre roadmaps, character dossiers, or spoiler-free plot primers.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => {
                userToggledSpoilerRef.current = true;
                setSpoilerFree((v) => !v);
              }}
              className={`inline-flex h-10 items-center gap-2 rounded-md border px-4 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                spoilerFree
                  ? 'border-[#E50914] bg-[#E50914]/15 text-white'
                  : 'border-[#252525] bg-[#0c0c0c] text-[#A1A1AA] hover:text-white'
              }`}
            >
              {spoilerFree ? (
                <ShieldCheck className="h-4 w-4 text-[#E50914]" />
              ) : (
                <ShieldOff className="h-4 w-4" />
              )}
              <span>{spoilerFree ? 'Spoiler-Free: ON' : 'Spoiler-Free: OFF'}</span>
            </button>

            {messages.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  stopStream();
                  setMessages([]);
                  setError(null);
                }}
                className="inline-flex h-10 items-center gap-1.5 rounded-md border border-[#252525] bg-[#0c0c0c] px-4 text-xs font-medium text-[#A1A1AA] hover:text-white transition-colors whitespace-nowrap cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>New Chat</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Active Title Context Bar */}
      {contextTitle && (
        <div className="mt-4 flex items-center justify-between gap-4 rounded-md border border-[#252525] bg-[#111111] px-4 py-2.5 text-xs">
          <span className="text-[#D4D4D8]">
            Focused context: <strong className="text-white">{contextTitle}</strong>
          </span>
          <button
            type="button"
            onClick={() => setSearchParams(new URLSearchParams())}
            className="text-[#A1A1AA] hover:text-white cursor-pointer"
          >
            Clear context
          </button>
        </div>
      )}

      {/* Chat Viewport */}
      <div className="mt-6 flex min-h-[520px] flex-col rounded-lg border border-[#252525] bg-[#0e0e0e]">
        <div className="flex-1 space-y-6 overflow-y-auto p-5 sm:p-7">
          {messages.length === 0 ? (
            <div className="mx-auto max-w-3xl py-8">
              <h2 className="font-display text-lg font-semibold text-white">
                Start a conversation with ANIME AI
              </h2>
              <p className="mt-1 text-sm text-[#A1A1AA]">
                Choose a curated prompt below or type any anime question.
              </p>

              <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
                {(contextTitle
                  ? [
                      `Explain the storyline and appeal of ${contextTitle} without spoilers`,
                      `Recommend 5 anime similar to ${contextTitle} and why they match`,
                      `Break down the main themes and visual style of ${contextTitle}`,
                      `What should I know before starting ${contextTitle}?`,
                    ]
                  : STARTER_PROMPTS
                ).map((prompt, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => sendMessage(prompt)}
                    className="rounded-lg border border-[#252525] bg-[#131313] p-4 text-left text-sm leading-relaxed text-[#D4D4D8] transition-colors hover:border-[#E50914]/70 hover:text-white cursor-pointer"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex flex-col ${
                  msg.role === 'user' ? 'items-end' : 'items-start'
                }`}
              >
                <div className="mb-1.5 flex items-center gap-2 text-[11px] font-mono text-[#71717A]">
                  <span>{msg.role === 'user' ? user?.display_name || 'You' : 'ANIME AI'}</span>
                  <span aria-hidden="true">·</span>
                  <span>{msg.timestamp}</span>
                </div>

                <div
                  className={`max-w-3xl rounded-lg px-5 py-4 ${
                    msg.role === 'user'
                      ? 'bg-[#E50914] text-white text-sm leading-relaxed'
                      : 'border border-[#252525] bg-[#141414] text-[#D4D4D8] w-full'
                  }`}
                >
                  {msg.role === 'user' ? (
                    <p className="whitespace-pre-wrap">{msg.content}</p>
                  ) : msg.content ? (
                    <MarkdownContent content={msg.content} />
                  ) : (
                    <span className="text-xs font-mono text-[#A1A1AA]">
                      Thinking through the anime archives...
                    </span>
                  )}
                </div>
              </div>
            ))
          )}

          {error && (
            <div className="rounded-md border border-[#E50914]/50 bg-[#1a0d0d] px-4 py-3 text-sm text-[#FCA5A5]">
              {error}
            </div>
          )}

          <div ref={bottomRef} />
        </div>

        {/* Input Composer */}
        <form
          onSubmit={handleSubmit}
          className="border-t border-[#252525] bg-[#111111] p-4 sm:p-5"
        >
          <div className="flex items-center gap-3">
            <input
              type="text"
              value={input}
              disabled={streaming}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask for anime recommendations, character lore, or similar titles..."
              className="h-12 flex-1 rounded-md border border-[#252525] bg-[#080808] px-4 text-sm text-white placeholder-[#71717A] focus:border-[#E50914] focus:outline-none disabled:opacity-60"
            />
            {streaming ? (
              <button
                type="button"
                onClick={stopStream}
                className="inline-flex h-12 items-center gap-2 rounded-md border border-[#E50914] bg-[#1a0d0d] px-5 text-sm font-medium text-white transition-colors hover:bg-[#E50914]/25 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                <span>Stop</span>
              </button>
            ) : (
              <button
                type="submit"
                disabled={!input.trim()}
                className="inline-flex h-12 items-center gap-2 rounded-md bg-[#E50914] px-5 text-sm font-medium text-white transition-colors hover:bg-[#B20710] disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Send className="h-4 w-4" />
                <span>Send</span>
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
