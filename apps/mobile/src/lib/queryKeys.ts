/**
 * Every TanStack Query key in one place, so Realtime invalidation and screens agree.
 * Convention: ['<entity>', id, '<facet>'].
 */
export const qk = {
  session: ['session'] as const,
  me: (userId: string) => ['profile', userId] as const,
  hasPin: (userId: string) => ['profile', userId, 'hasPin'] as const,
  devices: (userId: string) => ['profile', userId, 'devices'] as const,

  myClubs: (userId: string) => ['clubs', 'mine', userId] as const,
  club: (clubId: string) => ['club', clubId] as const,
  members: (clubId: string) => ['club', clubId, 'members'] as const,
  accounts: (clubId: string) => ['club', clubId, 'accounts'] as const,
  lobby: (clubId: string) => ['club', clubId, 'lobby'] as const,

  game: (gameId: string) => ['game', gameId] as const,

  history: (clubId: string, filters: unknown) => ['club', clubId, 'history', filters] as const,
  historyAll: (clubId: string) => ['club', clubId, 'history'] as const,
  stats: (clubId: string) => ['club', clubId, 'stats'] as const,
  chat: (clubId: string) => ['club', clubId, 'chat'] as const,

  cardTables: (clubId: string) => ['club', clubId, 'cardTables'] as const,
  cardTable: (tableId: string) => ['cardTable', tableId] as const,
  cardHand: (tableId: string) => ['cardTable', tableId, 'hand'] as const,
  // Outside the ['cardTable', id] prefix, which every move refreshes: these change once at most.
  cardWatch: (tableId: string) => ['cardWatch', tableId] as const,
  cardReplay: (tableId: string) => ['cardReplay', tableId] as const,
  cardScreenshots: (tableId: string) => ['cardScreenshots', tableId] as const,
  cardReplayTable: (tableId: string) => ['cardReplay', tableId, 'table'] as const,
  cardRecent: (clubId: string) => ['club', clubId, 'cardTables', 'recent'] as const,

  tournaments: (clubId: string) => ['club', clubId, 'tournaments'] as const,
  tournament: (tournamentId: string) => ['tournament', tournamentId] as const,
} as const
