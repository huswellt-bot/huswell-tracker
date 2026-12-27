"use client";

import { useEffect, useRef, useState } from "react";

const LONG_TEXT_LENGTH = 40;

/** Free text in a table or list. It wraps inside its column and shows three
    lines, with a button for the rest, so it never stretches or hides a row. */
export function LongText({ text, className = "" }: { text: string; className?: string }) {
  const body = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const long = text.length > LONG_TEXT_LENGTH || text.includes("\n");

  useEffect(() => {
    const element = body.current;
    if (!long || !element || open) return;
    const observer = new ResizeObserver(() => setHasMore(element.scrollHeight > element.clientHeight + 1));
    observer.observe(element);
    return () => observer.disconnect();
  }, [text, long, open]);

  // Reference numbers such as QTN-122626-53A stay on one line.
  const reference = text.length <= 24 && !/\s/.test(text) ? "whitespace-nowrap" : "";
  if (!long) return <span className={`${reference} ${className}`.trim() || undefined}>{text}</span>;
  return (
    <span className={`long-text ${className}`}>
      <span ref={body} className={`long-text-body ${open ? "block" : "line-clamp-3"}`}>{text}</span>
      {hasMore ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={(event) => {
            event.stopPropagation();
            setOpen((current) => !current);
          }}
          className="mt-0.5 text-[11px] font-medium text-[var(--color-accent-text)] underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-accent)]"
        >
          {open ? "Show less" : "Show more"}
        </button>
      ) : null}
    </span>
  );
}
