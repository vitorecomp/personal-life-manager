import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getSessionMessages, runStreamUrl, sessionChatStreamUrl } from '../api';
import { EMPTY_TRANSCRIPT, applyChatEvent, applyRunEvent, parseSse, type Transcript } from '../live/transcript';
import { tintedImageDataUrl } from '../hall/sprites';

/**
 * Follows a run's events (`GET /api/agent-runs/{id}/stream`, SSE) into a transcript. EventSource
 * resumes on its own with `Last-Event-ID`; replays are dropped by `seq`. Closes once the run ends.
 */
export function useRunStream(runId: string | null): Transcript {
  const [transcript, setTranscript] = useState<Transcript>(EMPTY_TRANSCRIPT);
  useEffect(() => {
    setTranscript(EMPTY_TRANSCRIPT);
    if (!runId || typeof window === 'undefined' || typeof window.EventSource === 'undefined') return undefined;
    let source: EventSource | null = null;
    try {
      source = new window.EventSource(runStreamUrl(runId));
    } catch {
      return undefined;
    }
    const handle = (e: MessageEvent) => {
      if (!e.data) return;
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(e.data);
      } catch {
        return;
      }
      if (!data || typeof data !== 'object') return;
      if (!data.event && e.type !== 'message') data = { ...data, event: e.type };
      setTranscript((prev) => {
        const next = applyRunEvent(prev, data);
        if (next.finished) source?.close();
        return next;
      });
    };
    source.addEventListener('message', handle as EventListener);
    source.addEventListener('run.snapshot', handle as EventListener);
    return () => {
      source?.removeEventListener('message', handle as EventListener);
      source?.removeEventListener('run.snapshot', handle as EventListener);
      source?.close();
    };
  }, [runId]);
  return transcript;
}

/** A visitor's transcript (latest messages) and a streaming chat into its gateway session. */
export function useVisitorChat(sessionId: string | null) {
  const messagesQuery = useQuery({
    queryKey: ['guild-visitor-messages', sessionId],
    enabled: Boolean(sessionId),
    queryFn: () => getSessionMessages(sessionId!),
  });
  const [live, setLive] = useState<Transcript>(EMPTY_TRANSCRIPT);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setLive(EMPTY_TRANSCRIPT);
    setError(null);
    return () => abortRef.current?.abort();
  }, [sessionId]);

  const send = useCallback(
    async (message: string) => {
      if (!sessionId || !message.trim()) return;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setSending(true);
      setError(null);
      setLive((prev) => ({ ...prev, finished: false, entries: [...prev.entries, { id: `u-${Date.now()}`, kind: 'user', text: message }] }));
      try {
        const res = await globalThis.fetch(sessionChatStreamUrl(sessionId), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
          body: JSON.stringify({ message }),
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const apply = (text: string) => {
          const { frames, rest } = parseSse(text);
          for (const f of frames) {
            let data: Record<string, unknown> = {};
            try {
              data = f.data ? JSON.parse(f.data) : {};
            } catch {
              data = { text: f.data };
            }
            setLive((prev) => applyChatEvent(prev, f.event, data));
          }
          return rest;
        };
        if (res.body && typeof res.body.getReader === 'function') {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer = apply(buffer + decoder.decode(value, { stream: true }));
          }
          apply(`${buffer}\n\n`);
        } else {
          apply(`${await res.text()}\n\n`);
        }
        setLive((prev) => applyChatEvent(prev, 'done', {}));
      } catch (e) {
        if ((e as Error).name !== 'AbortError') setError((e as Error).message || 'Chat failed');
      } finally {
        setSending(false);
      }
    },
    [sessionId],
  );

  return { messagesQuery, live, send, sending, error };
}

/** An image with crest greys recoloured, as a data URL; the original URL until ready (or without canvas). */
export function useTintedImage(url: string, crest: string | null): string {
  const [out, setOut] = useState(url);
  useEffect(() => {
    setOut(url);
    if (!crest || typeof Image === 'undefined') return undefined;
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      const tinted = tintedImageDataUrl(img, crest);
      if (tinted) setOut(tinted);
    };
    img.src = url;
    return () => {
      cancelled = true;
    };
  }, [url, crest]);
  return out;
}
