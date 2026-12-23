// amparts-player.js の型。形式の型は src/rig/export/partsheet.ts の PartsDoc。
export interface PartsPlayerEvent { motion: string; name?: string }
export class PartsAsset {
  constructor(doc: unknown, images?: Record<string, unknown>, base?: string);
  readonly images: Record<string, unknown>;
  need(file: string): Promise<unknown>;
  create(options?: { skin?: string; play?: string }): PartsCharacter;
}
export class PartsCharacter {
  constructor(asset: PartsAsset, options?: { skin?: string; play?: string });
  speed: number;
  play(name: string | undefined, options?: { loop?: boolean; then?: string; restart?: boolean }): boolean;
  playing(): string | null;
  on(type: 'event' | 'loop' | 'end', fn: (e: PartsPlayerEvent) => void): () => void;
  frame(): number;
  update(dt: number): void;
  setSlot(slot: string, variant: string | number | null): boolean;
  setSkin(name: string): boolean;
  files(): string[];
  draw(ctx: unknown, x: number, y: number, options?: { scale?: number; flipX?: boolean }): void;
}
export function load(url: string, options?: { all?: boolean; skin?: string; play?: string }): Promise<PartsAsset>;
export const VERSION: number;
