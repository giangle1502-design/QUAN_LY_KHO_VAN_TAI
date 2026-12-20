import { useLayoutEffect, useRef, useState } from 'react';

// Co trang in (khổ cố định `width` px) cho vừa bề ngang màn hình, không phải kéo ngang (LE 20/12/2026).
// Chỉ thu nhỏ trên màn hình (transform); khi in và khi Copy hình vẫn đúng khổ gốc.
export default function FitBox({ width, children }) {
  const outer = useRef(null);
  const inner = useRef(null);
  const [s, setS] = useState(1);
  const [h, setH] = useState(0);
  useLayoutEffect(() => {
    const fit = () => {
      const avail = outer.current?.parentElement?.clientWidth || width;
      const k = Math.min(1, avail / width);
      setS(k);
      setH((inner.current?.offsetHeight || 0) * k);
    };
    fit();
    const ro = new ResizeObserver(fit);
    if (outer.current?.parentElement) ro.observe(outer.current.parentElement);
    if (inner.current) ro.observe(inner.current);
    return () => ro.disconnect();
  }, [width]);
  return (
    <div ref={outer} className="fit-box" style={{ width: width * s, height: h || undefined, margin: '0 auto', overflow: 'hidden' }}>
      <div ref={inner} className="fit-box-in" style={{ width, transform: s < 1 ? `scale(${s})` : undefined, transformOrigin: 'top left' }}>{children}</div>
    </div>
  );
}
