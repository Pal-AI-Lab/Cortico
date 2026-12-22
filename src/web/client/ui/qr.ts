/** 二维码。白底黑码、四周留四格白边,不随主题变色:有的扫码器认不出反色的码。 */
import { encode } from 'uqr';

const SVG_NS = 'http://www.w3.org/2000/svg';
const QUIET_ZONE = 4;

export function qrCode(doc: Document, text: string, label: string): SVGSVGElement {
  const { size, data } = encode(text, { ecc: 'M', border: QUIET_ZONE });
  const shape = (tag: 'svg' | 'rect' | 'path', attrs: Record<string, string>): SVGElement => {
    const el = doc.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
    return el;
  };
  const dark = data.flatMap((row, y) => row.flatMap((on, x) => (on ? [`M${x} ${y}h1v1h-1z`] : []))).join('');
  const svg = shape('svg', { viewBox: `0 0 ${size} ${size}`, class: 'qrcode', role: 'img', 'aria-label': label, 'shape-rendering': 'crispEdges' });
  svg.append(shape('rect', { width: String(size), height: String(size), fill: '#fff' }), shape('path', { d: dark, fill: '#000' }));
  return svg as SVGSVGElement;
}
