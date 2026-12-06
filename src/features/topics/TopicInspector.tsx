import { useEffect, useMemo, useState } from 'react';
import { Braces, Check, ChevronDown, ChevronUp, Copy, Pause, Play, Search } from 'lucide-react';
import { useUiStore } from '@/app/uiStore';
import { LIVE_PROFILES } from '@/config/presetRegistry';
import { useDataSource, useSourceTopics } from '@/data/useDataSource';

export function TopicInspector() {
  const source = useDataSource();
  const open = useUiStore((s) => s.topicInspectorOpen);
  const setOpen = useUiStore((s) => s.setTopicInspectorOpen);

  const catalog = useSourceTopics();
  const topics = useMemo(() => catalog.filter((topic) => topic.advertised !== false), [catalog]);
  const [query, setQuery] = useState('');
  const [requestedTopic, setSelectedTopic] = useState('');
  const selectedTopic = topics.some(({ name }) => name === requestedTopic) ? requestedTopic : topics[0]?.name ?? '';
  const [paused, setPaused] = useState(false);
  const [copied, setCopied] = useState(false);
  const [message, setMessage] = useState<{ source: typeof source; topic: string; payload: unknown }>();
  const messagePayload = message?.source === source && message.topic === selectedTopic
    ? message.payload : source.getLatestTopicMessage(selectedTopic);

  useEffect(() => {
    if (!open || paused || !selectedTopic) return;
    const update = (payload: unknown) => setMessage({ source, topic: selectedTopic, payload });
    update(source.getLatestTopicMessage(selectedTopic));
    return source.subscribeTopicMessage(selectedTopic, update);
  }, [open, paused, selectedTopic, source]);

  const filteredTopics = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return topics;
    return topics.filter(
      (t) => t.name.toLowerCase().includes(q) || t.messageType.toLowerCase().includes(q),
    );
  }, [query, topics]);

  const selectedMeta = topics.find((t) => t.name === selectedTopic);
  const formattedJson = useMemo(() => JSON.stringify(messagePayload, null, 2) ?? 'null', [messagePayload]);
  const topicLabel = source.mode === 'live' ? LIVE_PROFILES[source.liveProfile ?? 'a2w'].topicLabel : '示例';
  const notice = selectedMeta?.warning ?? selectedMeta?.note;
  const canCopy = Boolean(messagePayload != null && navigator.clipboard);

  const handleCopy = async () => {
    if (!canCopy) return;
    try {
      await navigator.clipboard.writeText(formattedJson);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  if (!open) {
    const activeTopics = topics.filter((topic) => topic.status === 'active' && topic.hz > 0)
      .slice(0, 3).map(({ name, hz }) => `${name} (${hz} Hz)`).join(' · ');
    return (
      <div
        className="wb-topic-collapsed"
        role="button"
        tabIndex={0}
        aria-expanded={false}
        aria-label="展开话题与数据检查器"
        onClick={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <ChevronUp size={15} color="var(--color-accent)" />
          <Braces size={15} color="var(--color-secondary)" />
          <strong style={{ fontSize: 12 }}>话题与数据检查器</strong>
          <span className="wb-badge">{topics.length} 个话题 · {topicLabel}</span>
          <span
            className="wb-mono wb-hint"
            style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
          >
            {activeTopics || '等待话题数据'}
          </span>
        </div>
        <span style={{ fontSize: 11, color: 'var(--color-accent)', fontWeight: 500, whiteSpace: 'nowrap' }}>
          点击展开实时消息 ▲
        </span>
      </div>
    );
  }

  return (
    <section className="wb-topic-expanded" aria-label="话题与消息检查器">
      <div className="wb-panel-header" style={{ padding: '6px 12px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span className="wb-panel-title" style={{ fontSize: 12.5 }}>
            <Braces size={15} color="var(--color-accent)" />
            话题数据
          </span>
          <span className="wb-badge">{topics.length} 个话题 · {topicLabel}</span>
          <div style={{ position: 'relative', width: 190 }}>
            <Search
              size={12}
              color="var(--color-muted)"
              style={{ position: 'absolute', left: 8, top: 7, pointerEvents: 'none' }}
            />
            <input
              type="text"
              className="wb-input"
              style={{ height: 26, paddingLeft: 24, fontSize: 11 }}
              placeholder="筛选话题名或消息类型"
              aria-label="筛选话题"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            className="wb-btn wb-btn-sm"
            data-active={paused}
            onClick={() => setPaused(!paused)}
          >
            {paused ? <Play size={12} /> : <Pause size={12} />}
            {paused ? '继续刷新' : '暂停查看'}
          </button>
          <button type="button" className="wb-btn wb-btn-sm" onClick={handleCopy} disabled={!canCopy}>
            {copied ? <Check size={12} /> : <Copy size={12} />}
            {copied ? '已复制' : '复制 JSON'}
          </button>
          <button
            type="button"
            className="wb-icon-btn"
            style={{ width: 26, height: 26 }}
            aria-label="折叠话题检查器"
            onClick={() => setOpen(false)}
          >
            <ChevronDown size={15} />
          </button>
        </div>
      </div>

      <div className="wb-topic-split">
        <div className="wb-topic-list" role="listbox" aria-label="ROS 话题列表">
          {filteredTopics.length === 0 && (
            <div className="wb-topic-notice">{topics.length ? '没有匹配的话题' : '等待网关公布 ROS 话题'}</div>
          )}
          {filteredTopics.map((topic) => (
            <button
              key={topic.name}
              type="button"
              role="option"
              aria-selected={selectedTopic === topic.name}
              className="wb-topic-row"
              data-selected={selectedTopic === topic.name}
              title={topic.note ?? topic.name}
              onClick={() => setSelectedTopic(topic.name)}
            >
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  color: 'var(--color-text)',
                }}
              >
                <span
                  className="wb-status-dot"
                  data-status={topic.status === 'active' ? 'connected' : 'disconnected'}
                  style={{ width: 6, height: 6 }}
                />
                {topic.name}
              </span>
              <span
                style={{
                  color: 'var(--color-secondary)',
                  fontSize: 9.5,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {topic.messageType}
              </span>
              <span style={{ textAlign: 'right', color: 'var(--color-muted)' }}>
                {topic.hz > 0 ? `${topic.hz} Hz` : '—'}
              </span>
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0 }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '5px 12px',
              borderBottom: '1px solid var(--color-border)',
              background: 'var(--color-panel-alt)',
            }}
          >
            <span className="wb-mono wb-topic-selected" title={selectedMeta?.messageType}>
              {selectedMeta ? `${selectedTopic} (${selectedMeta.messageType})` : '暂无可用话题'}
            </span>
            <span className="wb-hint">
              {paused ? '已暂停刷新' : '大数组自动摘要'}
            </span>
          </div>
          {notice && <div className="wb-topic-notice">{notice}</div>}
          {messagePayload == null
            ? !notice && <div className="wb-topic-notice">{selectedMeta ? '等待消息' : '选择一个话题查看消息'}</div>
            : <pre className="wb-topic-json">{formattedJson}</pre>}
        </div>
      </div>
    </section>
  );
}
