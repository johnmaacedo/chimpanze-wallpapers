import { useEffect, useState } from 'react';
import { ShieldCheck, ShieldOff, Download } from 'lucide-react';
import { api, useStore, type SafeStatus } from '../api';
import { Btn, Segmented, Toggle } from './controls';

interface Comp { id: string; size: number; installed: boolean; job: { progress?: number; stage?: string; error?: string } | null }

const cleanErr = (e: any) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/** Live status of the safe mode's background check. */
export function useSafeStatus(): SafeStatus | null {
  const { state } = useStore();
  const [st, setSt] = useState<SafeStatus | null>(state?.safe || null);
  useEffect(() => { if (state?.safe) setSt(state.safe); }, [state?.safe]);
  useEffect(() => api.on('safe', (s: SafeStatus) => setSt(s)), []);
  return st;
}

/** Shortcut shown next to the switch (the user may have changed it in Ajustes). */
export function safeShortcut(g: any): string {
  const sc = g?.shortcuts;
  if (sc && (sc.enabled === false || (sc.off || []).includes('safe'))) return '';
  return (sc?.keys?.safe as string) || 'Ctrl+Shift+H';
}

/** Monitores page: switch the safe mode, pick its sensitivity, download the detector. */
export function SafeModePanel() {
  const { state, setGlobal, toast } = useStore();
  const st = useSafeStatus();
  const [comp, setComp] = useState<Comp | null>(null);
  useEffect(() => {
    const pick = (l: Comp[]) => setComp(l.find((c) => c.id === 'safe') || null);
    api.invoke<Comp[]>('components:list').then(pick).catch(() => {});
    return api.on('components', pick);
  }, []);
  if (!state) return null;
  const g = state.config.global;
  const installed = !!(st?.installed ?? comp?.installed);
  const on = !!g.safeMode && installed;
  const key = safeShortcut(g);
  const downloading = !!(comp?.job && comp.job.stage && !comp.job.error);

  const toggle = async (v: boolean) => {
    if (!installed) return;
    await setGlobal({ safeMode: v });
  };
  const install = async () => {
    try {
      await api.invoke('components:install', 'safe');
      await setGlobal({ safeMode: true });
    } catch (e) { toast({ kind: 'error', title: 'O download falhou', message: cleanErr(e) + ' Tente de novo: ele continua de onde parou.' }); }
  };

  return (
    <div className={`panel safe-panel ${on ? 'live' : ''}`}>
      <div className="safe-head">
        <div>
          <h3 style={{ margin: 0 }}>{on ? <ShieldCheck size={16} className="h-ico" /> : <ShieldOff size={16} className="h-ico" />} Modo seguro</h3>
          <span className="muted small">
            Esconde das listas e pula na troca automática os wallpapers sexualizados ou com nudez. A verificação roda no seu PC e cada imagem só é analisada uma vez.
            {key && <> Atalho: <b>{key}</b>.</>}
          </span>
        </div>
        <Toggle on={on} onChange={toggle} label="Modo seguro" />
      </div>
      {!installed ? (
        <div className="row" style={{ marginTop: 12, flexWrap: 'wrap' }}>
          <span className="small muted grow">Precisa do detector de conteúdo adulto (cerca de {Math.round((comp?.size || 90543085) / 1048576)} MB, baixado uma vez).</span>
          <Btn className="sm primary" disabled={downloading} onClick={install}><Download size={13} /> Baixar e ligar</Btn>
          {comp?.job?.stage && <div className="comp-bar" style={{ flexBasis: '100%' }}><i style={{ width: `${Math.round((comp.job.progress || 0) * 100)}%` }} /><span>{comp.job.stage}</span></div>}
          {comp?.job?.error && <span className="small" style={{ color: 'var(--danger)' }}>{comp.job.error}</span>}
        </div>
      ) : (
        <div style={{ marginTop: 12, opacity: on ? 1 : 0.5, pointerEvents: on ? 'auto' : 'none', transition: 'opacity .3s' }}>
          <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
            <span className="small muted">{(g.safeModeLevel || 'suggestive') === 'suggestive' ? 'Esconde imagens sexualizadas e com nudez' : 'Esconde só imagens com nudez explícita'}</span>
            <Segmented value={g.safeModeLevel || 'suggestive'} onChange={(v) => setGlobal({ safeModeLevel: v })}
              options={[{ value: 'suggestive', label: 'Sugestivo' }, { value: 'explicit', label: 'Só nudez explícita' }]} />
          </div>
          {st?.scanning && (
            <div className="comp-bar">
              <i style={{ width: `${Math.round((st.scanning.done / Math.max(1, st.scanning.total)) * 100)}%` }} />
              <span>Verificando {st.scanning.done} de {st.scanning.total} imagens… (ficam escondidas até serem verificadas)</span>
            </div>
          )}
          <span className="small muted" style={{ display: 'block', marginTop: 8 }}>
            Errou alguma? Na Galeria, clique com o botão direito na imagem e escolha “Sempre mostrar” ou “Sempre esconder”.
          </span>
        </div>
      )}
    </div>
  );
}
