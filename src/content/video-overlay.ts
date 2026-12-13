import type { VideoAnalysis, VideoRect } from '../shared/contracts';
import brand from '../shared/brand.css?inline';
import { mapBoardRect, overlayArrows, overlayLayer, squareCenter, visibleOverlay } from './overlay-geometry';

const svgNamespace = 'http://www.w3.org/2000/svg';

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>) {
  const node = document.createElementNS(svgNamespace, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
  return node;
}

function alignment(position: string): [number, number] {
  const [x, y] = position.split(' ');
  const ratio = (value: string | undefined) => {
    if (value === 'left' || value === 'top') return 0;
    if (value === 'right' || value === 'bottom') return 1;
    return value?.endsWith('%') ? Number.parseFloat(value) / 100 : .5;
  };
  return [ratio(x), ratio(y)];
}

export class VideoOverlay {
  private host: HTMLElement | null = null;
  private observer: ResizeObserver | null = null;
  private surface: HTMLElement | null = null;
  private drawing: SVGSVGElement | null = null;
  private bar: HTMLElement | null = null;
  private analysis: VideoAnalysis | null = null;
  private player: Element | null = null;
  private video: HTMLVideoElement | null = null;
  private geometryKey = '';
  private drawKey = '';
  private mapped = false;
  private previewFontRequested = false;

  bind(player: Element | null, video: HTMLVideoElement | null): void {
    if (this.player === player && this.video === video) return;
    this.detach();
    this.analysis = null;
    this.player = player;
    this.video = video;
  }

  invalidate(): void {
    this.analysis = null;
    this.render();
  }

  update(analysis: VideoAnalysis): void {
    if (import.meta.env.VITE_BENCH_OVERLAY !== '1') {
      this.analysis = analysis;
      this.render();
      return;
    }
    const start = performance.now();
    this.analysis = analysis;
    this.render();
    performance.measure('cbv:overlay-update', { start, end: performance.now() });
  }

  private detach(): void {
    if (!this.host) return;
    this.observer?.disconnect();
    this.video?.removeEventListener('resize', this.layout);
    document.removeEventListener('fullscreenchange', this.layout);
    this.host?.remove();
    this.host = this.surface = this.drawing = this.bar = null;
    this.geometryKey = this.drawKey = '';
    this.mapped = false;
  }

  private mount(): void {
    if (this.host || !this.player || !this.video) return;
    const host = document.createElement('cbv-video-overlay');
    host.setAttribute('aria-hidden', 'true');
    // YouTube stacks the video's container at z-index 10, so the arrows must sit above it.
    const layer = overlayLayer(getComputedStyle(this.video.parentElement ?? this.video).zIndex);
    host.style.cssText = `position:absolute;inset:0;pointer-events:none;z-index:${layer};overflow:hidden`;
    const root = host.attachShadow({ mode: 'closed' });
    const style = new CSSStyleSheet();
    style.replaceSync(brand + `
      .board { position:absolute; opacity:0; transition:opacity 120ms ease; }
      .board[data-visible] { opacity:1; }
      svg { display:block; height:100%; width:100%; overflow:visible; }
      .eval { position:absolute; inset-block:0; width:4px; background:var(--eval-black); border-radius:2px; overflow:hidden; }
      .eval::before { content:''; position:absolute; inset:0; background:var(--eval-white); transform:scaleY(var(--share)); transform-origin:bottom; }
      .eval[data-flipped]::before { transform-origin:top; }
      .eval::after { content:''; position:absolute; inset:50% 0 auto; border-top:1px solid var(--accent); }
      @media (prefers-reduced-motion:reduce) { .board { transition:none; } }
    `);
    root.adoptedStyleSheets = [style];
    const surface = document.createElement('div');
    surface.className = 'board';
    const drawing = svg('svg', { viewBox: '0 0 8 8', preserveAspectRatio: 'none' });
    const bar = document.createElement('div');
    bar.className = 'eval';
    surface.append(drawing, bar);
    root.append(surface);
    this.host = host;
    this.surface = surface;
    this.drawing = drawing;
    this.bar = bar;
    this.player.append(host);
    this.observer = new ResizeObserver(this.layout);
    this.observer.observe(this.player);
    this.observer.observe(this.video);
    this.video.addEventListener('resize', this.layout);
    document.addEventListener('fullscreenchange', this.layout);
  }

  private layout = (): void => {
    const { host, video, surface, bar } = this;
    const rect = this.analysis?.position?.rect;
    if (!host || !video?.videoWidth || !surface || !bar || !rect) return;
    const origin = host.getBoundingClientRect();
    const box = video.getBoundingClientRect();
    const style = getComputedStyle(video);
    const inset = (side: string) => (parseFloat(style.getPropertyValue(`border-${side}-width`)) || 0) +
      (parseFloat(style.getPropertyValue(`padding-${side}`)) || 0);
    const content: VideoRect = {
      x: box.left - origin.left + inset('left'),
      y: box.top - origin.top + inset('top'),
      width: box.width - inset('left') - inset('right'),
      height: box.height - inset('top') - inset('bottom'),
    };
    this.mapped = content.width > 0 && content.height > 0;
    surface.toggleAttribute('data-visible', this.mapped && this.isVisible());
    if (!this.mapped) return;
    const top = Math.max(0, content.y);
    const left = Math.max(0, content.x);
    const right = Math.max(0, origin.width - content.x - content.width);
    const bottom = Math.max(0, origin.height - content.y - content.height);
    host.style.clipPath = `inset(${top}px ${right}px ${bottom}px ${left}px)`;
    const mapped = mapBoardRect(rect, { width: video.videoWidth, height: video.videoHeight },
      content, style.objectFit, alignment(style.objectPosition));
    Object.assign(surface.style, {
      left: `${mapped.x}px`, top: `${mapped.y}px`,
      width: `${mapped.width}px`, height: `${mapped.height}px`,
    });
    bar.style.left = mapped.x - left >= 8 ? '-8px' : '3px';
  };

  private isVisible(): boolean {
    const data = this.analysis;
    return Boolean(data && visibleOverlay(data.enabled, data.position, data.result?.fen, data.exploring));
  }

  private render(): void {
    const data = this.analysis;
    if (!this.isVisible() || !data?.position || !data.result) {
      this.surface?.removeAttribute('data-visible');
      return;
    }
    this.mount();
    if (!this.surface || !this.bar || !this.drawing) return;
    const { rect, flipped } = data.position;
    const geometryKey = JSON.stringify(rect);
    if (geometryKey !== this.geometryKey) {
      this.geometryKey = geometryKey;
      this.layout();
    }
    this.surface.toggleAttribute('data-visible', this.mapped);
    this.bar.hidden = !data.evalBar;
    if (data.evalBar) {
      this.bar.toggleAttribute('data-flipped', flipped);
      this.bar.style.setProperty('--share', String(data.result.whiteShare));
    }
    if (data.preview && !this.previewFontRequested) {
      this.previewFontRequested = true;
      void fetch(chrome.runtime.getURL('fonts/nunito-700.woff2'))
        .then(response => response.arrayBuffer())
        .then(bytes => new FontFace('CBV Nunito', bytes, { weight: '700' }).load())
        .then(face => { document.fonts.add(face); })
        .catch(() => undefined);
    }
    const arrows = overlayArrows(data.result.moves, data.arrowCount, data.preview);
    const drawKey = JSON.stringify([flipped, arrows]);
    if (drawKey === this.drawKey) return;
    this.drawKey = drawKey;
    this.drawing.replaceChildren(...arrows.reverse().map(({ uci, rank, number }) => {
      const [x, y] = squareCenter(uci.slice(0, 2), flipped);
      const [tx, ty] = squareCenter(uci.slice(2, 4), flipped);
      const length = Math.hypot(tx - x, ty - y);
      const dx = (tx - x) / length;
      const dy = (ty - y) / length;
      const width = rank === 1 ? .17 : rank === 2 ? .13 : .1;
      const head = .28;
      const bx = tx - dx * head;
      const by = ty - dy * head;
      const color = `var(--arrow-${rank})`;
      const group = svg('g', { opacity: `var(--arrow-opacity-${rank})`, fill: color });
      group.append(svg('line', { x1: x, y1: y, x2: bx, y2: by, stroke: color,
        'stroke-width': width, 'stroke-linecap': 'round' }));
      group.append(svg('polygon', { points: `${tx},${ty} ${bx - dy * width},${by + dx * width} ${bx + dy * width},${by - dx * width}` }));
      if (number) {
        const label = svg('text', { x, y, fill: 'var(--bg)', 'font-size': .27, 'font-weight': 700,
          'font-family': 'CBV Nunito, var(--typeface)', 'text-anchor': 'middle', 'dominant-baseline': 'central' });
        label.textContent = String(number);
        group.append(svg('circle', { cx: x, cy: y, r: .19 }), label);
      }
      return group;
    }));
  }
}
