import React from 'react';

function renderInline(text: string): React.ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-white">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={idx}
          className="rounded bg-[#1e1e1e] px-1.5 py-0.5 font-mono text-xs text-white"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export function MarkdownContent({ content }: { content: string }) {
  const lines = content.split('\n');
  const blocks: React.ReactNode[] = [];
  let listItems: string[] = [];

  const flushList = (keyPrefix: number) => {
    if (listItems.length === 0) return;
    blocks.push(
      <ul key={`list-${keyPrefix}`} className="my-2.5 space-y-1.5 pl-5 list-disc text-[#D4D4D8]">
        {listItems.map((item, i) => (
          <li key={i} className="leading-relaxed">
            {renderInline(item)}
          </li>
        ))}
      </ul>
    );
    listItems = [];
  };

  lines.forEach((rawLine, index) => {
    const line = rawLine.trim();
    if (!line) {
      flushList(index);
      return;
    }

    if (line.startsWith('### ')) {
      flushList(index);
      blocks.push(
        <h4 key={index} className="mt-4 mb-1.5 font-display text-sm font-semibold text-white">
          {renderInline(line.slice(4))}
        </h4>
      );
      return;
    }

    if (line.startsWith('## ')) {
      flushList(index);
      blocks.push(
        <h3 key={index} className="mt-4 mb-2 font-display text-base font-semibold text-white">
          {renderInline(line.slice(3))}
        </h3>
      );
      return;
    }

    if (line.startsWith('# ')) {
      flushList(index);
      blocks.push(
        <h2 key={index} className="mt-4 mb-2 font-display text-lg font-bold text-white">
          {renderInline(line.slice(2))}
        </h2>
      );
      return;
    }

    if (/^[-*•]\s+/.test(line)) {
      listItems.push(line.replace(/^[-*•]\s+/, ''));
      return;
    }

    if (/^\d+\.\s+/.test(line)) {
      listItems.push(line.replace(/^\d+\.\s+/, ''));
      return;
    }

    flushList(index);
    blocks.push(
      <p key={index} className="my-2 leading-relaxed text-[#D4D4D8]">
        {renderInline(line)}
      </p>
    );
  });

  flushList(lines.length);

  return <div className="text-sm">{blocks}</div>;
}
