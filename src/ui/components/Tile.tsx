import { memo, useEffect, useRef, useState } from 'react';
import { Film, Sparkles, BoxSelect, Scissors, Check, SlidersHorizontal, Music2, ShieldQuestion, ShieldOff } from 'lucide-react';
import { useThumb, mediaUrl, type MediaItem, type AppState } from '../api';

type ImageCfg = NonNullable<AppState['config']['images']>[string];

/** Gallery tile — lazy thumbnail; videos/GIFs play on hover. */
export const Tile = memo(function Tile({ item, onOpen, current, index, selected, selecting, onToggle, onMenu, dimg }: {
  item: MediaItem; onOpen: (index: number) => void; current?: boolean; index: number;
  /** Multi-selection (Ctrl/Shift+click, or the round mark). */
  selected?: boolean; selecting?: boolean; onToggle?: (index: number, shift: boolean) => void; onMenu?: (index: number, x: number, y: number) => void;
  /** The picture's own settings (config.images[..]). */
  dimg?: ImageCfg;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [hover, setHover] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setVisible(true); io.disconnect(); } }, { rootMargin: '300px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  const thumb = useThumb(visible ? item.edited || item.path : null);
  const animated = item.type !== 'image';
  return (
    // A plain element (not an animated one): a gallery has hundreds of tiles, and one spring +
    // layout tracker per tile made opening the Galeria stall. Entrance and hover are CSS only.
    <div
      ref={ref}
      style={{ ['--i' as any]: Math.min(index, 24) }}
      className={`tile ${selected ? 'sel' : ''} ${selecting ? 'selecting' : ''} ${item.safe === 'pending' || item.safe === 'hidden' ? 'safe-blur' : ''}`}
      onClick={(e) => { if (onToggle && (e.ctrlKey || e.metaKey || e.shiftKey || selecting)) onToggle(index, e.shiftKey); else onOpen(index); }}
      onContextMenu={(e) => { if (onMenu) { e.preventDefault(); onMenu(index, e.clientX, e.clientY); } }}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      tabIndex={0}
      onKeyDown={(e) => { if (e.key === 'Enter') onOpen(index); }}
    >
      {!thumb && <div className="skeleton" />}
      {thumb && !(hover && item.type === 'video') && <img src={item.type === 'gif' && hover ? mediaUrl(item.path) : thumb} alt="" loading="lazy" draggable={false} />}
      {hover && item.type === 'video' && <video src={mediaUrl(item.path)} autoPlay muted loop playsInline />}
      <div className="shade" />
      <div className="badges">
        {current && <span className="badge cur">No ar</span>}
        {item.upscaled && <span className="badge k4"><Sparkles size={10} /> 4K</span>}
        {item.edited && <span className="badge ed">Editado</span>}
        {dimg?.depth === false && <span className="badge d3off" title="Profundidade 3D desligada nesta imagem"><BoxSelect size={10} /> 3D off</span>}
        {dimg?.cut ? <span className="badge cutn" title="Recorte refeito"><Scissors size={10} /> Recorte {dimg.cut}</span> : null}
        {dimg?.look && <span className="badge look" title="Tem ajustes próprios de movimento"><SlidersHorizontal size={10} /> Próprio</span>}
        {!dimg?.music && dimg?.musicCat && <span className="badge look" title="Tem categoria de música"><Music2 size={10} /></span>}
        {dimg?.music && <span className="badge look" title={`Música: ${dimg.music.title}`}><Music2 size={10} /></span>}
        {item.safe === 'pending' && <span className="badge safe" title="O modo seguro ainda está verificando esta imagem"><ShieldQuestion size={10} /> Verificando</span>}
        {item.safe === 'hidden' && <span className="badge safe" title="Escondida pelo modo seguro"><ShieldOff size={10} /> Escondida</span>}
        {animated && <span className="badge anim"><Film size={10} /> {item.type === 'gif' ? 'GIF' : 'Vídeo'}</span>}
      </div>
      {onToggle && <button className="tile-mark" title="Selecionar (Ctrl+clique)" onClick={(e) => { e.stopPropagation(); onToggle(index, e.shiftKey); }}>{selected && <Check size={13} />}</button>}
      <div className="meta ellipsis">{item.name}</div>
    </div>
  );
});
