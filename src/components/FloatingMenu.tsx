import { useEffect, useLayoutEffect, useRef, useState } from 'react';

// Gap between the menu and the edge of the map
const MARGIN = 8;

type Point = { x: number; y: number };

export const menuItemClass =
  'w-full px-2.5 py-2 text-[13.5px] text-left text-[#141413] hover:bg-[#F0EEE6] rounded-md transition-colors';

interface FloatingMenuProps {
  /** Click point inside the map */
  x: number;
  y: number;
  /** Opens again at the click point when this changes */
  resetKey: string;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}

/**
 * A small menu inside the map: opens at the click point, never reaches past
 * the edges (also when the panel or the menu changes size), can be dragged
 * by its header and closes on a click outside.
 */
export const FloatingMenu = ({ x, y, resetKey, title, onClose, children }: FloatingMenuProps) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<Point | null>(null);
  const positionRef = useRef<Point | null>(null);

  const place = (point: Point) => {
    const menu = menuRef.current;
    const pane = menu?.offsetParent as HTMLElement | null;
    if (!menu || !pane) return;
    const next = {
      x: Math.max(MARGIN, Math.min(point.x, pane.clientWidth - menu.offsetWidth - MARGIN)),
      y: Math.max(MARGIN, Math.min(point.y, pane.clientHeight - menu.offsetHeight - MARGIN)),
    };
    positionRef.current = next;
    setPosition(next);
  };

  useLayoutEffect(() => {
    const menu = menuRef.current;
    const pane = menu?.offsetParent;
    if (!menu || !pane) return;
    place({ x, y });
    const observer = new ResizeObserver(() => {
      if (positionRef.current) place(positionRef.current);
    });
    observer.observe(menu);
    observer.observe(pane);
    return () => observer.disconnect();
  }, [resetKey, x, y]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) onClose();
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [onClose]);

  const startDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = positionRef.current;
    if (!start || event.button !== 0) return;
    event.preventDefault();
    const offset = { x: event.clientX - start.x, y: event.clientY - start.y };
    const move = (e: PointerEvent) => place({ x: e.clientX - offset.x, y: e.clientY - offset.y });
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
  };

  return (
    <div
      ref={menuRef}
      style={{
        position: 'absolute',
        left: position?.x ?? 0,
        top: position?.y ?? 0,
        maxHeight: `calc(100% - ${2 * MARGIN}px)`,
        visibility: position ? 'visible' : 'hidden',
      }}
      // nopan/nowheel: dragging or scrolling the menu must not move the map
      className="nodrag nopan nowheel bg-white shadow-xl rounded-xl p-1.5 z-50 w-[240px] max-w-[calc(100%-16px)] overflow-y-auto border border-[#E8E6DC]"
    >
      <div
        onPointerDown={startDrag}
        title="Drag to move"
        className="px-2.5 py-1.5 text-xs text-[#5E5D59] border-b border-[#E8E6DC] flex items-center justify-between gap-2 cursor-grab active:cursor-grabbing select-none touch-none"
      >
        <span className="truncate">{title}</span>
        <span aria-hidden="true" className="text-[#A8A598] leading-none">⠿</span>
      </div>
      {children}
    </div>
  );
};
