import { damageZoneRegistry } from '@shared/damageZoneRegistry.js'
import type { ZoneDefinition } from './types'

export const ZONE_DEFINITIONS = Object.values(damageZoneRegistry.nodes).filter(
  (n) => n.field,
) as readonly ZoneDefinition[]

export const ZONE_DEFINITION_BY_KEY = new Map(ZONE_DEFINITIONS.map((zone) => [zone.key, zone]))
