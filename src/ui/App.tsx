import { Activity, lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion, MotionConfig } from 'motion/react';
import { GLIDE, SNAP } from './motion';
import { Logo } from './components/Logo';
import {
  MonitorSmartphone, Images, Palette, Sparkles, Settings2, Minus, Square, X, PanelBottomClose, Eye, Pause, Play,
  CheckCircle2, AlertTriangle, XCircle, Info, ListTodo, SkipForward, Maximize2, FolderOpen, ShieldCheck, ShieldOff,
} from 'lucide-react';
import { safeShortcut } from './components/SafeMode';
import { api, StoreCtx, useStore, useStoreValue, useThumb, folderName, type Toast } from './api';
import { MonitorsPage } from './pages/Monitors';
// The other pages load the first time they are opened (faster start, less memory up front).
const GalleryPage = lazy(() => import('./pages/Gallery').then((m) => ({ default: m.GalleryPage })));
const EditorPage = lazy(() => import('./pages/Editor').then((m) => ({ default: m.EditorPage })));
const UpscalePage = lazy(() => import('./pages/Upscale').then((m) => ({ default: m.UpscalePage })));
const SettingsPage = lazy(() => import('./pages/Settings').then((m) => ({ default: m.SettingsPage })));
// …and are fetched quietly once the window is idle, so the first click on them is instant too.
if (typeof window !== 'undefined') {
  const warm = () => { import('./pages/Gallery'); import('./pages/Upscale'); import('./pages/Editor'); import('./pages/Settings'); };
  setTimeout(() => ((window as any).requestIdleCallback ? (window as any).requestIdleCallback(warm, { timeout: 4000 }) : warm()), 1500);
}
import { Btn } from './components/controls';
import { useCountdown } from './components/MonitorStage';
import { ChatGptResult } from './components/ChatGptResult';

type Page = 'monitors' | 'gallery' | 'editor' | 'upscale' | 'settings';

export function App() {
  const store = useStoreValue();
  return (
    <StoreCtx.Provider value={store}>
      <MotionConfig reducedMotion={store.state?.config.global.reduceMotion ? 'always' : 'user'}>
        <Shell />
      </MotionConfig>
    </StoreCtx.Provider>
  );
}

function Shell() {
  const { state, sched, newMonitor } = useStore();
  const [page, setPageRaw] = useState<Page>('monitors');
  // Pages slide in the direction of the menu (down the list = from the right), like macOS panes.
  const ORDER: Page[] = ['monitors', 'gallery', 'editor', 'upscale', 'settings'];
  const [dir, setDir] = useState(1);
  /** Pages opened once stay alive (hidden) so coming back is instant and keeps the scroll. */
  const [visited, setVisited] = useState<Set<Page>>(() => new Set(['monitors']));
  const setPage = (p: Page) => {
    setDir(ORDER.indexOf(p) >= ORDER.indexOf(page) ? 1 : -1);
    setPageRaw(p);
    setVisited((v) => (v.has(p) ? v : new Set(v).add(p)));
  };
  const [selected, setSelected] = useState<string | null>(null);
  const [compact, setCompact] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [leaving, setLeaving] = useState<null | 'hide' | 'min'>(null);
  const [peek, setPeek] = useState(false);
  const [editImage, setEditImage] = useState<string | null>(null);
  /** Tool the Editor should open on (set by the Galeria actions) and where the picture came from. */
  const [editTool, setEditTool] = useState<string | null>(null);
  const [editFrom, setEditFrom] = useState<'gallery' | null>(null);
  /** Picture the Upscale page should open with (sent by the Galeria). */
  const [upFile, setUpFile] = useState<string | null>(null);

  useEffect(() => {
    return api.on('window', (w: any) => {
      if ('compact' in w) setCompact(!!w.compact);
      if ('maximized' in w) setMaximized(!!w.maximized);
      if (w.shown) setLeaving(null);
    });
  }, []);
  useEffect(() => { if (state) setCompact(state.compact); }, [!!state]);
  // Theme: 'cocoa' is the stylesheet's default; the others override its tokens.
  const theme = state?.config.global.theme || 'cocoa';
  const firstTheme = useRef(true);
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'cocoa') delete root.dataset.theme; else root.dataset.theme = theme;
    if (firstTheme.current) { firstTheme.current = false; return; }
    root.classList.add('theme-fade');
    const t = setTimeout(() => root.classList.remove('theme-fade'), 520);
    return () => clearTimeout(t);
  }, [theme]);
  useEffect(() => {
    if (!state) return;
    if (!selected || (!state.monitors.some((m) => m.id === selected) && !state.offline.some((o) => o.id === selected))) {
      setSelected(state.monitors[0]?.id || null);
    }
  }, [state, selected]);
  useEffect(() => { if (newMonitor) { setPage('monitors'); setSelected(newMonitor.id); } }, [newMonitor]);
  // "Retocar no Editor" (result of an expansion) opens that picture in the Editor.
  useEffect(() => {
    const open = (e: Event) => { setEditImage((e as CustomEvent<string>).detail); setEditTool(null); setEditFrom(null); setPage('editor'); };
    const up = (e: Event) => { setUpFile((e as CustomEvent<string>).detail); setPage('upscale'); };
    window.addEventListener('cw-open-editor', open);
    window.addEventListener('cw-open-upscale', up);
    return () => { window.removeEventListener('cw-open-editor', open); window.removeEventListener('cw-open-upscale', up); };
  }, []);

  // Hold "P" (outside text fields) to peek at the wallpaper through the window.
  const opacityRef = useRef(1);
  opacityRef.current = state?.config.global.uiOpacity ?? 1;
  useEffect(() => {
    const isField = (t: EventTarget | null) => t instanceof HTMLElement && /INPUT|TEXTAREA|SELECT/.test(t.tagName);
    const down = (e: KeyboardEvent) => { if (e.key.toLowerCase() === 'p' && !e.repeat && !isField(e.target)) setPeek(true); };
    const up = (e: KeyboardEvent) => { if (e.key.toLowerCase() === 'p') setPeek(false); };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', () => setPeek(false));
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
  }, []);
  useEffect(() => { api.invoke('win:opacity', peek ? 0.06 : opacityRef.current); }, [peek]);

  // The window is a normal (opaque) Windows window: minimizing uses Windows' own animation,
  // closing to the tray fades the content out quickly first.
  const leave = (kind: 'hide' | 'min') => {
    if (kind === 'min') { api.invoke('win:minimize'); return; }
    setLeaving(kind);
    setTimeout(() => {
      api.invoke('win:hide');
      setTimeout(() => setLeaving(null), 400);
    }, 140);
  };
  const toggleCompact = () => api.invoke('win:compact', !compact).then((v) => setCompact(!!v));

  if (!state) {
    return <div className="app-shell" style={{ display: 'grid', placeItems: 'center' }}><motion.div animate={{ scale: [0.95, 1.05, 0.95] }} transition={{ repeat: Infinity, duration: 1.6 }}><Logo size={96} /></motion.div></div>;
  }

  if (compact) return <><CompactView onExpand={toggleCompact} peek={peek} setPeek={setPeek} /><Toasts /></>;

  const nav: { id: Page; label: string; icon: any; ai?: boolean }[] = [
    { id: 'monitors', label: 'Monitores', icon: MonitorSmartphone },
    { id: 'gallery', label: 'Galeria', icon: Images },
    { id: 'editor', label: 'Editor', icon: Palette, ai: true },
    { id: 'upscale', label: 'Upscale 4K', icon: Sparkles },
    { id: 'settings', label: 'Ajustes', icon: Settings2 },
  ];
  const activeCount = state.monitors.filter((m) => state.config.monitors[m.id]?.folder || state.config.monitors[m.id]?.fixed).length;

  return (
    <motion.div
      className={`app-shell ${maximized ? 'maximized' : ''}`}
      initial={{ opacity: 0 }}
      animate={{ opacity: leaving ? 0 : 1 }}
      transition={{ duration: leaving ? 0.14 : 0.22, ease: 'easeOut' }}
    >
      <div className="titlebar">
        <div className="brand"><Logo size={24} />Chimpanzé Wallpapers</div>
        <div className="spacer" />
        <div className="tools">
          <button className={`tb-btn ${sched?.globalPaused ? 'on' : ''}`} title={sched?.globalPaused ? 'Retomar trocas' : 'Pausar todas as trocas'} onClick={() => api.invoke('scheduler:pause', !sched?.globalPaused)}>
            {sched?.globalPaused ? <Play size={15} /> : <Pause size={15} />}
          </button>
          <SafeButton size={15} />
          <button className="tb-btn" title="Espiar o wallpaper (segure, ou segure a tecla P)" onMouseDown={() => setPeek(true)} onMouseUp={() => setPeek(false)} onMouseLeave={() => setPeek(false)}><Eye size={16} /></button>
          <button className="tb-btn" title="Modo compacto" onClick={toggleCompact}><PanelBottomClose size={16} /></button>
          <span className="tb-sep" />
          <button className="tb-btn" title="Minimizar" onClick={() => leave('min')}><Minus size={16} /></button>
          <button className="tb-btn" title={maximized ? 'Restaurar' : 'Maximizar'} onClick={() => api.invoke('win:maximize')}><Square size={13} /></button>
          <button className="tb-btn close" title="Fechar para a bandeja" onClick={() => leave('hide')}><X size={17} /></button>
        </div>
      </div>

      <nav className="nav">
        {nav.map((n) => (
          <motion.button key={n.id} className={`nav-item ${page === n.id ? 'active' : ''}`} onClick={() => setPage(n.id)} whileTap={{ scale: 0.96 }} transition={SNAP}>
            {page === n.id && <motion.span layoutId="nav-pill" className="pill" transition={GLIDE} />}
            <n.icon size={18} />
            <span>{n.label}</span>
            {n.ai && <span className="ai-dot" title="Com IA" />}
          </motion.button>
        ))}
        <div className="nav-foot">
          <div className="nav-status">
            <b>{state.monitors.length}</b> monitor(es) ligado(s), <b>{activeCount}</b> com wallpaper do app.
          </div>
        </div>
      </nav>

      <main className="main">
        <Suspense fallback={null}>
          <Pane id="monitors" page={page} visited={visited} dir={dir}><MonitorsPage selected={selected} setSelected={setSelected} /></Pane>
          <Pane id="gallery" page={page} visited={visited} dir={dir}><GalleryPage onEdit={(p, tool) => { setEditImage(p); setEditTool(tool || null); setEditFrom('gallery'); setPage('editor'); }} /></Pane>
          <Pane id="editor" page={page} visited={visited} dir={dir} keep={false}><EditorPage initialPath={editImage} initialTool={editTool} clearInitial={() => { setEditImage(null); setEditTool(null); }} onBack={editFrom === 'gallery' ? () => { setEditFrom(null); setPage('gallery'); } : undefined} /></Pane>
          <Pane id="upscale" page={page} visited={visited} dir={dir}><UpscalePage initialFile={upFile} clearInitial={() => setUpFile(null)} /></Pane>
          <Pane id="settings" page={page} visited={visited} dir={dir}><SettingsPage /></Pane>
        </Suspense>
      </main>

      <Toasts />
      <Jobs />
      <NewMonitorModal />
      <ChatGptResult />
      <AnimatePresence>{peek && <motion.div className="peek-hint" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>Espiando o wallpaper</motion.div>}</AnimatePresence>
    </motion.div>
  );
}

/**
 * One page of the window. Once opened it stays mounted but hidden (React Activity: no effects,
 * no work while hidden), so switching between Galeria, Editor and Upscale is instant and each
 * page keeps its scroll, filters and selection. Only the page coming in animates (a short CSS
 * slide), never two heavy pages at once.
 */
function Pane({ id, page, visited, dir, keep = true, children }: { id: Page; page: Page; visited: Set<Page>; dir: number; keep?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const scroll = useRef(0);
  const active = page === id;
  useLayoutEffect(() => {
    const el = ref.current?.querySelector<HTMLElement>('.page');
    if (active) {
      if (el && scroll.current) el.scrollTop = scroll.current;
      const pane = ref.current;
      if (pane) { pane.classList.remove('pane-in-l', 'pane-in-r'); void pane.offsetWidth; pane.classList.add(dir > 0 ? 'pane-in-r' : 'pane-in-l'); }
    }
  }, [active]);
  // The Editor holds a WebGL canvas and full-size pictures: it is closed when left, as before.
  if (!visited.has(id) || (!keep && !active)) return null;
  return (
    <Activity mode={active ? 'visible' : 'hidden'}>
      <div ref={ref} className="page-pane" onScrollCapture={(e) => { const t = e.target as HTMLElement; if (active && t.classList && t.classList.contains('page')) scroll.current = t.scrollTop; }}>{children}</div>
    </Activity>
  );
}

function Toasts() {
  const { toasts, dismiss } = useStore();
  const icon = (t: Toast) => (t.kind === 'ok' ? <CheckCircle2 size={17} /> : t.kind === 'warn' ? <AlertTriangle size={17} /> : t.kind === 'error' ? <XCircle size={17} /> : <Info size={17} />);
  return (
    <div className="toasts">
      <AnimatePresence initial={false}>
        {toasts.map((t) => (
          <motion.div key={t.id} layout className={`toast ${t.kind}`} onClick={() => dismiss(t.id)}
            initial={{ opacity: 0, x: 60, scale: 0.9 }} animate={{ opacity: 1, x: 0, scale: 1 }} exit={{ opacity: 0, x: 60, scale: 0.9 }}
            transition={{ type: 'spring', stiffness: 420, damping: 32 }}>
            <span className="ic">{icon(t)}</span>
            <div style={{ minWidth: 0 }}><b>{t.title}</b>{t.message && <span>{t.message}</span>}</div>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

function Jobs() {
  const { jobs } = useStore();
  const [open, setOpen] = useState(false);
  const active = jobs.filter((j) => j.status === 'running' || j.status === 'queued');
  const running = jobs.find((j) => j.status === 'running');
  if (!jobs.length) return null;
  return (
    <>
      <div className="jobs-fab">
        <Btn className={running ? 'primary' : ''} onClick={() => setOpen((o) => !o)}>
          <ListTodo size={16} /> {active.length ? `${active.length} tarefa(s)` : 'Tarefas'}
          {running && <span style={{ fontVariantNumeric: 'tabular-nums' }}>{Math.round(running.progress * 100)}%</span>}
        </Btn>
      </div>
      <AnimatePresence>
        {open && (
          <motion.div className="jobs-panel" initial={{ opacity: 0, y: 16, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 12, scale: 0.97 }} transition={{ type: 'spring', stiffness: 380, damping: 30 }}>
            <div className="row" style={{ marginBottom: 10 }}>
              <b className="grow">Tarefas na GPU</b>
              <Btn className="sm ghost" onClick={() => api.invoke('jobs:clear')}>Limpar concluídas</Btn>
            </div>
            {jobs.slice(0, 30).map((j) => (
              <motion.div key={j.id} className="job" layout>
                <div className="top">
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div className="t ellipsis">{j.kind === 'upscale' ? 'Upscale: ' : ''}{j.title}</div>
                    <div className="s ellipsis">{j.status === 'error' ? j.error : j.stage}</div>
                  </div>
                  {(j.status === 'running' || j.status === 'queued') && <Btn className="sm icon ghost" title="Cancelar" onClick={() => api.invoke('jobs:cancel', j.id)}><X size={14} /></Btn>}
                  {j.status === 'done' && j.result?.output && <Btn className="sm icon ghost" title="Mostrar no Explorer" onClick={() => api.invoke('shell:reveal', j.result.output)}><FolderOpen size={14} /></Btn>}
                </div>
                {(j.status === 'running' || j.status === 'queued') && <div className="bar"><i style={{ width: `${Math.round(j.progress * 100)}%` }} /></div>}
              </motion.div>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

function NewMonitorModal() {
  const { newMonitor, clearNewMonitor, state, setMonitor } = useStore();
  if (!state) return null;
  const known = Object.values(state.config.monitors).filter((c) => c.folder && c.id !== newMonitor?.id);
  const choose = async () => {
    if (!newMonitor) return;
    const f = await api.invoke<string | null>('dialog:folder', `Pasta de wallpapers para ${newMonitor.name}`);
    if (f) { await setMonitor(newMonitor.id, { folder: f }); clearNewMonitor(); }
  };
  return (
    <AnimatePresence>
      {newMonitor && (
        <motion.div className="scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={clearNewMonitor}>
          <motion.div className="modal" initial={{ scale: 0.9, y: 30, opacity: 0 }} animate={{ scale: 1, y: 0, opacity: 1 }} exit={{ scale: 0.95, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 360, damping: 28 }} onClick={(e) => e.stopPropagation()}>
            <motion.div initial={{ rotate: -12, scale: 0.6 }} animate={{ rotate: 0, scale: 1 }} transition={{ type: 'spring', stiffness: 300, damping: 12, delay: 0.1 }}
              style={{ width: 56, height: 56, borderRadius: 16, display: 'grid', placeItems: 'center', background: 'var(--sunset)', color: '#2a1308' }}>
              <MonitorSmartphone size={28} />
            </motion.div>
            <h2>Novo monitor detectado</h2>
            <p><b>{newMonitor.name}</b>, {newMonitor.rect.width}×{newMonitor.rect.height}. Quer colocar wallpapers do app nele?</p>
            <div className="stack" style={{ gap: 8 }}>
              <Btn className="primary" onClick={choose}><FolderOpen size={16} /> Escolher uma pasta</Btn>
              {known.slice(0, 3).map((c) => (
                <Btn key={c.id} onClick={async () => { await setMonitor(newMonitor.id, { folder: c.folder, intervalSec: c.intervalSec, order: c.order, transition: c.transition, fit: c.fit }); clearNewMonitor(); }}>
                  Usar a mesma pasta do {c.alias || c.name} ({folderName(c.folder)})
                </Btn>
              ))}
              <Btn className="ghost" onClick={clearNewMonitor}>Agora não (fica com o wallpaper do Windows)</Btn>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Title bar switch of the safe mode (same as its shortcut). */
function SafeButton({ size }: { size: number }) {
  const { state } = useStore();
  if (!state) return null;
  const on = !!state.config.global.safeMode && !!state.safe?.installed;
  const key = safeShortcut(state.config.global);
  const title = (on ? 'Modo seguro ligado: wallpapers sexualizados ou com nudez escondidos. Clique para desligar' : 'Ligar o modo seguro (esconde wallpapers sexualizados ou com nudez)') + (key ? ` (${key})` : '');
  return (
    <button className={`tb-btn ${on ? 'on safe-on' : ''}`} title={title} aria-pressed={on} onClick={() => api.invoke('safe:toggle').catch(() => {})}>
      {on ? <ShieldCheck size={size} /> : <ShieldOff size={size} />}
    </button>
  );
}

function CompactView({ onExpand, peek, setPeek }: { onExpand: () => void; peek: boolean; setPeek: (v: boolean) => void }) {
  const { state, sched } = useStore();
  if (!state) return null;
  return (
    <motion.div className="compact-shell" initial={{ opacity: 0, scale: 0.92 }} animate={{ opacity: 1, scale: 1 }} transition={{ type: 'spring', stiffness: 380, damping: 30 }}>
      <div className="compact-head">
        <Logo size={22} />
        <b style={{ fontFamily: 'var(--display)', fontSize: 12 }}>Chimpanzé</b>
        <div className="tools">
          <button className={`tb-btn ${sched?.globalPaused ? 'on' : ''}`} onClick={() => api.invoke('scheduler:pause', !sched?.globalPaused)} title="Pausar ou retomar">
            {sched?.globalPaused ? <Play size={14} /> : <Pause size={14} />}
          </button>
          <SafeButton size={14} />
          <button className="tb-btn" title="Espiar (segure)" onMouseDown={() => setPeek(true)} onMouseUp={() => setPeek(false)} onMouseLeave={() => setPeek(false)}><Eye size={15} /></button>
          <button className="tb-btn" title="Expandir" onClick={onExpand}><Maximize2 size={14} /></button>
          <button className="tb-btn close" title="Fechar para a bandeja" onClick={() => api.invoke('win:hide')}><X size={15} /></button>
        </div>
      </div>
      <div className="compact-list">
        {state.monitors.map((m, i) => <CompactRow key={m.id} id={m.id} index={m.index} name={state.config.monitors[m.id]?.alias || m.name} delay={i * 0.05} />)}
      </div>
    </motion.div>
  );
}

function CompactRow({ id, index, name, delay }: { id: string; index: number; name: string; delay: number }) {
  const { state } = useStore();
  const cfg = state!.config.monitors[id];
  const thumb = useThumb(cfg ? cfg.fixed || cfg.current : null);
  const cd = useCountdown(id);
  return (
    <motion.div className="cm" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} transition={{ delay, type: 'spring', stiffness: 400, damping: 30 }}>
      <div className="th">{thumb && <AnimatePresence mode="popLayout"><motion.img key={thumb} src={thumb} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} /></AnimatePresence>}<span className="n">{index}</span></div>
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="ellipsis" style={{ fontWeight: 700, fontSize: 12.5 }}>{name}</div>
        <div className="muted small">{cfg?.fixed ? 'Fixado' : cfg?.folder ? (cd ? `Troca em ${cd}` : 'Troca manual') : 'Sem pasta'}</div>
      </div>
      <Btn className="sm icon" disabled={!cfg?.folder} title="Próximo" onClick={() => api.invoke('monitor:next', id).catch(() => {})}><SkipForward size={14} /></Btn>
    </motion.div>
  );
}
