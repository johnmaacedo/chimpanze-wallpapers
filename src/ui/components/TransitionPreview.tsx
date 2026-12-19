import { useEffect, useRef } from 'react';
import { Engine } from '../../wallpaper/engine';
import { useStore, TRANSITION_LIST } from '../api';

/**
 * Plays the real wallpaper shader between two images in a small canvas, so the
 * user sees exactly what will happen on the desktop.
 */
export function TransitionPreview({ a, b, transition, duration, easing, fit }: { a: string | null; b: string | null; transition: string; duration: number; easing: string; fit: string }) {
  const box = useRef<HTMLDivElement>(null);
  const engineRef = useRef<Engine | null>(null);
  const visible = useRef(true);
  const { state } = useStore();
  const off = state?.config.global.transitionsOff || [];
  const intensity = state?.config.global.transitionIntensity ?? 1;
  const cfgRef = useRef({ transition, duration, easing, off });
  cfgRef.current = { transition, duration, easing, off };

  useEffect(() => {
    if (!box.current) return;
    // A fresh canvas each time: the page can be hidden and shown again (its engine is destroyed
    // while hidden, and a destroyed engine's WebGL context cannot be used again).
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'width:100%;height:100%;display:block;border-radius:14px';
    box.current.appendChild(canvas);
    let engine: Engine;
    try { engine = new Engine(canvas); } catch { canvas.remove(); return; }
    engine.reloadOnLoss = false;
    engine.maxFrameMs = 1000 / 60 - 1.5;
    engineRef.current = engine;
    // Off screen (scrolled away) or app in the background: no frames at all.
    const io = new IntersectionObserver(([e]) => { visible.current = e.isIntersecting; engine.setPaused(!visible.current || document.hidden); }, { threshold: 0.05 });
    io.observe(canvas);
    const onVis = () => engine.setPaused(!visible.current || document.hidden);
    document.addEventListener('visibilitychange', onVis);
    return () => { io.disconnect(); document.removeEventListener('visibilitychange', onVis); engine.destroy(); engineRef.current = null; canvas.remove(); };
  }, []);

  useEffect(() => { engineRef.current?.setSettings({ fit: fit as any, kenBurns: false, intensity }); }, [fit, intensity]);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !a) return;
    let alive = true;
    let flip = false;
    const pics = [a, b || a];
    engine.show({ url: pics[0], type: 'image', transition: 'idle', duration: 0, easing: 'linear', instant: true });
    const loop = () => {
      if (!alive) return;
      // Hidden: wait and try again, without starting transitions nobody sees.
      if (!visible.current || document.hidden) { timer = window.setTimeout(loop, 1000); return; }
      flip = !flip;
      const c = cfgRef.current;
      let name = c.transition;
      if (name === 'random' || name === 'randomSoft' || name === 'inherit') {
        // Same pool as the scheduler: "suave" = soft + motion, minus the ones turned off.
        let pool = TRANSITION_LIST.filter((t) => (name !== 'randomSoft' || t.cat === 'soft' || t.cat === 'motion') && !c.off.includes(t.id));
        if (!pool.length) pool = TRANSITION_LIST;
        name = pool[Math.floor(Math.random() * pool.length)].id;
      }
      engine.show({ url: pics[flip ? 1 : 0], type: 'image', transition: name, duration: c.duration, easing: c.easing, instant: false });
      timer = window.setTimeout(loop, c.duration + 1100);
    };
    let timer = window.setTimeout(loop, 500);
    return () => { alive = false; clearTimeout(timer); };
  }, [a, b, transition]);

  return <div ref={box} style={{ width: '100%', height: '100%' }} />;
}
