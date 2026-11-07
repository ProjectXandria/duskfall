import * as THREE from 'three';

export interface AABB {
  min: THREE.Vector3;
  max: THREE.Vector3;
}

export function aabb(minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): AABB {
  return {
    min: new THREE.Vector3(minX, minY, minZ),
    max: new THREE.Vector3(maxX, maxY, maxZ),
  };
}

export interface Updateable {
  update(dt: number): void;
}

export type EventHandler = (data?: unknown) => void;

export class EventBus {
  private map = new Map<string, EventHandler[]>();
  on(event: string, fn: EventHandler): void {
    const arr = this.map.get(event);
    if (arr) arr.push(fn);
    else this.map.set(event, [fn]);
  }
  emit(event: string, data?: unknown): void {
    const arr = this.map.get(event);
    if (!arr) return;
    for (const fn of arr) fn(data);
  }
}

// Shared temp vectors — import these instead of allocating in hot loops.
export const TMP = {
  v1: new THREE.Vector3(),
  v2: new THREE.Vector3(),
  v3: new THREE.Vector3(),
  v4: new THREE.Vector3(),
};
