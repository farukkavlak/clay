import { BlockInKey } from '../keys';

/** Counts the writes to each block's instances, so a value built from all of them is built again only after one. */
export class Versions {
  private readonly counts = new Map<BlockInKey, number>();

  changed(block: BlockInKey): void {
    this.counts.set(block, this.of(block) + 1);
  }

  of(block: BlockInKey): number {
    return this.counts.get(block) ?? 0;
  }
}
