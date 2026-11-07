import type { EventBus } from '../core/types';
import type { PlayerAPI } from '../player/index';
import type { RPGAPI } from './rpg';

// ---------------------------------------------------------------------------
// wireEconomy: kill/pickup -> cash/XP/heal. Toasts for pickups are owned by
// the HUD ('pickup' listener); kill rewards toast here at kill time.
// ---------------------------------------------------------------------------

export interface WireEconomyDeps {
  player: PlayerAPI;
  rpg: RPGAPI;
  events: EventBus;
}

interface NpcKilledEvent {
  kind?: string;
}

interface PickupEvent {
  type?: string;
  amount?: number;
}

export function wireEconomy(deps: WireEconomyDeps): void {
  const { player, rpg, events } = deps;

  events.on('npcKilled', (d) => {
    const data = d as NpcKilledEvent | undefined;
    if (data?.kind === 'gang') {
      rpg.addCash(40);
      rpg.addXP(25);
      events.emit('toast', { text: '+$40' });
    } else if (data?.kind === 'cop') {
      rpg.addXP(40);
      events.emit('toast', { text: '+40 XP' });
    }
    // peds: no reward (heat is the NPC system's business)
  });

  events.on('pickup', (d) => {
    const data = d as PickupEvent | undefined;
    if (data?.type === 'cash') {
      const n = typeof data.amount === 'number' ? Math.floor(data.amount) : 0;
      if (n > 0) rpg.addCash(n);
    } else if (data?.type === 'health') {
      player.heal(30);
    }
  });
}
