import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Lock, MessageCircle, Search, Send, Trash2 } from 'lucide-react';
import { apiFetch } from '../utils/api';
import { formatDateTime } from '../utils/geo';
import type { ChatChannel, ChatMessage, ChatThread, UserProfile } from '../types';

interface ChatPanelProps {
  user: UserProfile;
  threads: ChatThread[];
  latestIncomingMessage: { thread_key: string; message: ChatMessage } | null;
  latestDeletedMessage?: { thread_key: string; message_id: number } | null;
  preferredThreadKey?: string | null;
  onThreadsUpdated: () => Promise<void>;
}

const QUICK_REPLIES = [
  'Já estou chegando',
  'Atraso de 5 min',
  'Estou no local',
] as const;

export default function ChatPanel({
  user,
  threads,
  latestIncomingMessage,
  latestDeletedMessage,
  preferredThreadKey,
  onThreadsUpdated,
}: ChatPanelProps) {
  const [channelFilter, setChannelFilter] = useState<'all' | ChatChannel>('all');
  const [search, setSearch] = useState('');
  const [selectedThreadKey, setSelectedThreadKey] = useState<string>(
    preferredThreadKey || threads[0]?.thread_key || ''
  );
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [errMsg, setErrMsg] = useState('');
  const [confirmDeleteMsg, setConfirmDeleteMsg] = useState<ChatMessage | null>(null);
  const [deletingMsg, setDeletingMsg] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const filteredThreads = useMemo(() => {
    const q = search.trim().toLowerCase();
    return threads.filter((t) => {
      if (channelFilter !== 'all' && t.channel !== channelFilter) return false;
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        t.subtitle.toLowerCase().includes(q) ||
        (t.order_code || '').toLowerCase().includes(q)
      );
    });
  }, [threads, channelFilter, search]);

  const activeThread = useMemo(
    () =>
      threads.find((t) => t.thread_key === selectedThreadKey) ||
      filteredThreads[0] ||
      null,
    [threads, filteredThreads, selectedThreadKey]
  );

  useEffect(() => {
    if (preferredThreadKey) {
      setChannelFilter('all');
      setSelectedThreadKey(preferredThreadKey);
    }
  }, [preferredThreadKey]);

  // Auto-select first available thread if none selected
  useEffect(() => {
    if (!selectedThreadKey && threads.length > 0) {
      setSelectedThreadKey(threads[0].thread_key);
    }
  }, [threads, selectedThreadKey]);

  // Fetch messages & mark read whenever selected thread changes
  useEffect(() => {
    if (!activeThread) {
      setMessages([]);
      return;
    }
    let mounted = true;
    setLoadingMsgs(true);
    setErrMsg('');
    apiFetch<{ messages: ChatMessage[]; can_send: boolean }>(
      `/api/chat/messages?threadKey=${encodeURIComponent(activeThread.thread_key)}`
    )
      .then((res) => {
        if (!mounted) return;
        setMessages(res.messages || []);
        if (activeThread.unread_count > 0) {
          apiFetch('/api/chat/read', {
            method: 'POST',
            body: JSON.stringify({ thread_key: activeThread.thread_key }),
          })
            .then(() => onThreadsUpdated())
            .catch(() => {});
        }
      })
      .catch((err: any) => {
        if (mounted) setErrMsg(err.message || 'Erro ao carregar conversa.');
      })
      .finally(() => {
        if (mounted) setLoadingMsgs(false);
      });

    return () => {
      mounted = false;
    };
  }, [activeThread?.thread_key]);

  // Append incoming real-time message idempotently if it belongs to the open thread
  useEffect(() => {
    if (!latestIncomingMessage || !activeThread) return;
    if (latestIncomingMessage.thread_key !== activeThread.thread_key) return;
    const incoming = latestIncomingMessage.message;
    setMessages((prev) => {
      if (prev.some((m) => m.id === incoming.id)) return prev;
      return [...prev, incoming];
    });
    if (incoming.sender_id !== user.id) {
      apiFetch('/api/chat/read', {
        method: 'POST',
        body: JSON.stringify({ thread_key: activeThread.thread_key }),
      })
        .then(() => onThreadsUpdated())
        .catch(() => {});
    }
  }, [latestIncomingMessage, activeThread?.thread_key, user.id]);

  // Remove deleted message immediately in real time
  useEffect(() => {
    if (!latestDeletedMessage || !activeThread) return;
    if (latestDeletedMessage.thread_key !== activeThread.thread_key) return;
    setMessages((prev) => prev.filter((m) => m.id !== latestDeletedMessage.message_id));
  }, [latestDeletedMessage, activeThread?.thread_key]);

  // Scroll to bottom when messages change
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, activeThread?.thread_key]);

  async function handleConfirmDeleteMessage() {
    if (!confirmDeleteMsg || user.role !== 'admin') return;
    setDeletingMsg(true);
    setErrMsg('');
    try {
      await apiFetch(`/api/chat/messages/${confirmDeleteMsg.id}`, { method: 'DELETE' });
      const deletedId = confirmDeleteMsg.id;
      setMessages((prev) => prev.filter((m) => m.id !== deletedId));
      setConfirmDeleteMsg(null);
      await onThreadsUpdated();
    } catch (err: any) {
      setErrMsg(err.message || 'Erro ao excluir mensagem.');
    } finally {
      setDeletingMsg(false);
    }
  }

  async function sendMessageText(rawText: string) {
    const text = rawText.trim();
    if (!activeThread || !text || !activeThread.can_send || sending) return;
    setSending(true);
    setErrMsg('');
    try {
      const res = await apiFetch<{ message: ChatMessage }>('/api/chat/messages', {
        method: 'POST',
        body: JSON.stringify({
          thread_key: activeThread.thread_key,
          message: text,
        }),
      });
      if (rawText === draft) setDraft('');
      setMessages((prev) => {
        if (prev.some((m) => m.id === res.message.id)) return prev;
        return [...prev, res.message];
      });
      await onThreadsUpdated();
    } catch (err: any) {
      setErrMsg(err.message || 'Não foi possível enviar a mensagem.');
    } finally {
      setSending(false);
    }
  }

  async function handleSend(e: FormEvent) {
    e.preventDefault();
    await sendMessageText(draft);
  }

  function channelBadgeLabel(channel: ChatChannel): string {
    if (channel === 'client_courier') return 'Cliente ↔️ Motoboy';
    if (channel === 'client_central') return 'Cliente ↔️ Central';
    return 'Motoboy ↔️ Central';
  }

  return (
    <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl overflow-hidden shadow-sm">
      <div className="bg-zinc-950 text-white px-5 py-4 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <MessageCircle className="w-5 h-5 text-orange-500" />
          <div>
            <h2 className="font-display text-lg font-bold text-white">
              Chat do Aplicativo
            </h2>
            <p className="text-xs text-zinc-400">
              {user.role === 'admin'
                ? 'A Central visualiza e acompanha todas as conversas (Cliente ↔️ Central, Motoboy ↔️ Central e Cliente ↔️ Motoboy).'
                : user.role === 'client'
                ? 'Converse com a Central ou com o motoboy durante a corrida.'
                : 'Converse com a Central ou com o cliente durante a corrida.'}
            </p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 min-h-[540px]">
        {/* Threads Sidebar */}
        <div className="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-zinc-200 dark:border-zinc-800 flex flex-col bg-zinc-50/70 dark:bg-zinc-950/60">
          <div className="p-3 space-y-2.5 border-b border-zinc-200 dark:border-zinc-800">
            <div className="relative">
              <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar conversa..."
                className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 focus:outline-none focus:ring-2 focus:ring-orange-500"
              />
            </div>

            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setChannelFilter('all')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors ${
                  channelFilter === 'all'
                    ? 'bg-orange-600 text-white'
                    : 'bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-800'
                }`}
              >
                Todas
              </button>
              {(user.role === 'admin' || user.role === 'client') && (
                <button
                  type="button"
                  onClick={() => setChannelFilter('client_central')}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors ${
                    channelFilter === 'client_central'
                      ? 'bg-purple-700 text-white'
                      : 'bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-800'
                  }`}
                >
                  Cliente ↔️ Central
                </button>
              )}
              {(user.role === 'admin' || user.role === 'courier') && (
                <button
                  type="button"
                  onClick={() => setChannelFilter('courier_central')}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors ${
                    channelFilter === 'courier_central'
                      ? 'bg-purple-700 text-white'
                      : 'bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-800'
                  }`}
                >
                  Motoboy ↔️ Central
                </button>
              )}
              <button
                type="button"
                onClick={() => setChannelFilter('client_courier')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors ${
                  channelFilter === 'client_courier'
                    ? 'bg-blue-700 text-white'
                    : 'bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-800'
                }`}
              >
                Cliente ↔️ Motoboy
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-zinc-200 dark:divide-zinc-800 max-h-[460px]">
            {filteredThreads.length === 0 ? (
              <div className="p-6 text-center text-xs text-zinc-500">
                Nenhuma conversa disponível neste filtro.
              </div>
            ) : (
              filteredThreads.map((t) => {
                const isSelected = activeThread?.thread_key === t.thread_key;
                return (
                  <button
                    key={t.thread_key}
                    type="button"
                    onClick={() => setSelectedThreadKey(t.thread_key)}
                    className={`w-full text-left px-4 py-3 transition-colors space-y-1 ${
                      isSelected
                        ? 'bg-orange-50 dark:bg-orange-950/40 border-l-4 border-orange-600'
                        : 'hover:bg-zinc-100 dark:hover:bg-zinc-900'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-xs text-zinc-900 dark:text-white truncate">
                        {t.title}
                      </span>
                      {t.unread_count > 0 && (
                        <span className="px-1.5 py-0.5 rounded-full bg-orange-600 text-white text-[10px] font-bold font-mono shrink-0">
                          {t.unread_count}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span
                        className={`px-1.5 py-0.5 rounded font-semibold ${
                          t.channel === 'client_courier'
                            ? 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200'
                            : 'bg-purple-100 text-purple-800 dark:bg-purple-950 dark:text-purple-200'
                        }`}
                      >
                        {channelBadgeLabel(t.channel)}
                      </span>
                      {t.last_message_at && (
                        <span className="text-zinc-400 text-[10px]">
                          {formatDateTime(t.last_message_at)}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-zinc-500 truncate">
                      {t.last_message || t.subtitle}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Active Conversation Messages */}
        <div className="lg:col-span-8 flex flex-col justify-between bg-white dark:bg-zinc-900">
          {!activeThread ? (
            <div className="flex-1 flex items-center justify-center p-8 text-sm text-zinc-500">
              Selecione uma conversa ao lado para visualizar ou enviar mensagens.
            </div>
          ) : (
            <>
              <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2 bg-zinc-50/50 dark:bg-zinc-950/40">
                <div>
                  <div className="font-display font-bold text-sm text-purple-950 dark:text-purple-200">
                    {activeThread.title}
                  </div>
                  <div className="text-xs text-zinc-500">{activeThread.subtitle}</div>
                </div>
                <span
                  className={`px-2.5 py-1 rounded-lg text-xs font-semibold ${
                    activeThread.can_send
                      ? 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200'
                      : 'bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300'
                  }`}
                >
                  {activeThread.can_send ? 'Conversa Aberta' : 'Histórico Salvo'}
                </span>
              </div>

              <div className="flex-1 p-4 space-y-3 overflow-y-auto max-h-[380px] bg-zinc-50/40 dark:bg-zinc-950/30">
                {loadingMsgs ? (
                  <div className="text-center text-xs text-zinc-500 py-8">
                    Carregando mensagens...
                  </div>
                ) : messages.length === 0 ? (
                  <div className="text-center text-xs text-zinc-500 py-8">
                    Nenhuma mensagem ainda. Todas as mensagens enviadas aqui ficam salvas.
                  </div>
                ) : (
                  messages.map((m) => {
                    const isMine = m.sender_id === user.id;
                    const roleTag =
                      m.sender_role === 'admin'
                        ? 'Central'
                        : m.sender_role === 'courier'
                        ? 'Motoboy'
                        : 'Cliente';
                    return (
                      <div
                        key={m.id}
                        className={`flex ${isMine ? 'justify-end' : 'justify-start'}`}
                      >
                        <div
                          className={`max-w-[80%] rounded-2xl px-4 py-2.5 text-sm shadow-sm ${
                            isMine
                              ? 'bg-orange-600 text-white rounded-br-sm'
                              : m.sender_role === 'admin'
                              ? 'bg-purple-900 text-white rounded-bl-sm'
                              : 'bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100 rounded-bl-sm'
                          }`}
                        >
                          <div
                            className={`flex items-center justify-between gap-3 text-[10px] font-bold mb-1 ${
                              isMine
                                ? 'text-orange-100'
                                : m.sender_role === 'admin'
                                ? 'text-purple-200'
                                : 'text-purple-700 dark:text-purple-300'
                            }`}
                          >
                            <span>
                              {m.sender_name} ({roleTag})
                            </span>
                            {user.role === 'admin' && (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteMsg(m)}
                                title="Excluir mensagem definitivamente"
                                aria-label="Excluir mensagem"
                                className={`p-1 rounded transition-colors ${
                                  isMine || m.sender_role === 'admin'
                                    ? 'text-white/80 hover:text-white hover:bg-black/25'
                                    : 'text-red-500 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-950/40'
                                }`}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                          <div className="whitespace-pre-wrap break-words leading-relaxed">
                            {m.message}
                          </div>
                          <div
                            className={`text-[10px] mt-1 text-right ${
                              isMine || m.sender_role === 'admin'
                                ? 'text-white/75'
                                : 'text-zinc-400'
                            }`}
                          >
                            {formatDateTime(m.created_at)}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
                <div ref={messagesEndRef} />
              </div>

              <div className="p-3 border-t border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900">
                {errMsg && (
                  <div className="mb-2 text-xs text-red-600 dark:text-red-400">{errMsg}</div>
                )}

                {activeThread.can_send ? (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-semibold text-zinc-500 mr-0.5">
                        Respostas rápidas:
                      </span>
                      {QUICK_REPLIES.map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          disabled={sending}
                          onClick={() => sendMessageText(preset)}
                          className="px-2.5 py-1 rounded-lg border border-purple-200 dark:border-purple-800 bg-purple-50/70 dark:bg-purple-950/30 hover:bg-orange-50 dark:hover:bg-orange-950/40 hover:border-orange-400 text-[11px] font-semibold text-purple-900 dark:text-purple-200 transition-colors disabled:opacity-50"
                        >
                          {preset}
                        </button>
                      ))}
                    </div>
                    <form onSubmit={handleSend} className="flex items-center gap-2">
                      <input
                        type="text"
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        maxLength={2000}
                        placeholder="Digite sua mensagem..."
                        className="flex-1 px-3.5 py-2.5 text-sm rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                      />
                      <button
                        type="submit"
                        disabled={sending || !draft.trim()}
                        className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-sm font-semibold disabled:opacity-50"
                      >
                        <Send className="w-4 h-4" />
                        Enviar
                      </button>
                    </form>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 text-xs text-blue-800 dark:text-blue-200 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 rounded-xl px-3.5 py-2.5">
                    <Lock className="w-4 h-4 shrink-0" />
                    <span>
                      O chat entre Cliente e Motoboy fica liberado para envio somente durante a corrida. As mensagens anteriores permanecem salvas.
                    </span>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Modal: Confirmar exclusão definitiva de mensagem do chat (Somente Central) */}
      {confirmDeleteMsg && user.role === 'admin' && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-md w-full max-h-[calc(100dvh-1.5rem)] flex flex-col overflow-hidden p-5 sm:p-6 space-y-4 shadow-2xl">
            <h3 className="font-display text-lg font-bold text-red-700 dark:text-red-400 shrink-0">
              Excluir mensagem do chat
            </h3>
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain space-y-3">
              <p className="text-sm text-zinc-600 dark:text-zinc-300">
                Tem certeza que deseja excluir esta mensagem de{' '}
                <strong>{confirmDeleteMsg.sender_name}</strong>? Ela será apagada definitivamente para não acumular dados e não ficará guardada no histórico.
              </p>
              <div className="rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 p-3 text-xs text-zinc-700 dark:text-zinc-300 max-h-28 overflow-y-auto break-words">
                {confirmDeleteMsg.message}
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2 shrink-0">
              <button
                type="button"
                onClick={() => setConfirmDeleteMsg(null)}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-zinc-300 dark:border-zinc-700"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={deletingMsg}
                onClick={handleConfirmDeleteMessage}
                className="px-4 py-2 text-xs font-bold rounded-lg bg-red-600 hover:bg-red-700 text-white disabled:opacity-50"
              >
                {deletingMsg ? 'Excluindo...' : 'Excluir Definitivamente'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
