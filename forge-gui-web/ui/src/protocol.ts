// Mirrors forge-gui-web/PROTOCOL.md. Change the spec first, then this file.

export type EntityRef = { kind: 'card' | 'player'; id: number }

export type PhaseName =
  | 'UNTAP' | 'UPKEEP' | 'DRAW' | 'MAIN1' | 'COMBAT_BEGIN' | 'COMBAT_DECLARE_ATTACKERS'
  | 'COMBAT_DECLARE_BLOCKERS' | 'COMBAT_FIRST_STRIKE_DAMAGE' | 'COMBAT_DAMAGE' | 'COMBAT_END'
  | 'MAIN2' | 'END_OF_TURN' | 'CLEANUP'

export type LogEntry = { type: string; message: string }

// The client's game: the wire GameWire plus the log, which the store keeps from state.logAppend.
export type GameDto = GameWire & { log: LogEntry[] }

export type GameWire = {
  turn: number
  phase: PhaseName | null
  activePlayerId: number | null
  priorityPlayerId: number | null
  localPlayerIds: number[]
  gameOver: boolean
  winner: string | null
  turnOrder?: number[]
}

export type ManaPool = { W: number; U: number; B: number; R: number; G: number; C: number }

export type PlayerDto = {
  id: number
  name: string
  isAI: boolean
  life: number
  poison: number
  counters: Record<string, number>
  mana: ManaPool
  handCount: number
  libraryCount: number
  libraryTop?: number // the top card of the library, when you may see it (Courser of Kruphix, Future Sight)
  zones: { hand: number[]; battlefield: number[]; graveyard: number[]; exile: number[]; command: number[] }
  avatarImg: string | null
  discordId?: string // the Discord user at this seat (a Discord Activity game); avatarImg is then their picture
  hasLost: boolean
  colorIdentity?: string[]
  commanders?: { cardId: number; casts: number; tax: number }[]
  commanderDamage?: { cardId: number; name?: string; damage: number }[]
}

export type ZoneName = 'hand' | 'library' | 'battlefield' | 'graveyard' | 'exile' | 'command' | 'stack' | 'other'

/** A number one of the card's abilities counts now ("for each card your opponents have drawn this turn"). `text` is that ability's text, as in the card's rules text; `name` is the script's name for it (X). */
export type CardCount = { text: string; name: string; value: number }

export type CardStatName = 'damage' | 'life' | 'kills' | 'casts' | 'games' | 'wins'

export type CardDto = {
  id: number
  zone: ZoneName
  ownerId: number
  controllerId: number
  hidden: boolean
  name: string
  img: string | null
  backImg: string | null
  manaCost: string
  colors: string
  typeLine: string
  types: string[]
  text: string
  power: number | null
  toughness: number | null
  basePower?: number
  baseToughness?: number
  loyalty: number | null
  defense: number | null
  damage: number
  counters: Record<string, number>
  keywords: string[]
  keywordLabels?: Record<string, string[]>
  counts?: CardCount[] // the live numbers its abilities count, worked out by the engine; absent when none
  stats?: Partial<Record<CardStatName, number>> // lifetime plus this game; absent when the face is hidden or there's nothing to show
  tapped: boolean
  sick: boolean
  phasedOut: boolean
  faceDown: boolean
  token: boolean
  attachedToId: number | null
  attachedToPlayerId: number | null
  attachmentIds: number[]
  exiledWithId: number | null
  heldExileIds: number[]
  commander: boolean
  sprocket: number | null
}

export type StackItemDto = {
  id: number
  sourceCardId: number | null
  activatorId: number | null
  text: string
  isAbility: boolean
  isTrigger: boolean
  targets: EntityRef[]
  targetStackIds?: number[] // the stack items it targets (a counterspell); absent when none
}

export type CombatBand = {
  attackerIds: number[]
  defender: EntityRef | null
  blockerIds: number[]
  plannedBlockerIds: number[]
}
export type CombatDto = { bands: CombatBand[] }

export type CombatAssist = {
  attackers: { id: number; dies: boolean; damage: number }[]
  blockers: { id: number; dies: boolean }[]
  players: { id: number; lifeAfter: number; poisonAfter: number; lethal: boolean }[]
}

export type BlockersAssist = {
  attackers: {
    attackerId: number
    canBlock: number[]
    cannotBlock: { id: number; reason: string }[]
    minBlockers: number
  }[]
}

export type ManaAssist = {
  players: { id: number; total: number; open: Record<string, number> }[]
}

export type AssistMessage =
  | { t: 'assist'; kind: 'combat'; combat: CombatAssist | null }
  | { t: 'assist'; kind: 'blockers'; blockers: BlockersAssist | null }
  | { t: 'assist'; kind: 'mana'; mana: ManaAssist | null }

export type ChoiceItem = { i: number; label: string; ref: EntityRef | null }

export type Ask = { t: 'ask'; id: number } & (
  | { kind: 'confirm'; title: string; message: string; cardId: number | null; options: string[]; defaultIndex: number }
  | { kind: 'option'; title: string; message: string; options: string[]; defaultIndex: number }
  | { kind: 'input'; title: string; message: string; initial: string; options: string[] | null; numeric: boolean }
  | { kind: 'choose'; title: string; message: string; min: number; max: number; items: ChoiceItem[]; selected: number[] }
  | { kind: 'order'; title: string; message: string; min: number; max: number; items: ChoiceItem[]; cardId: number | null; stack?: boolean }
  | { kind: 'ability'; cardId: number; items: (ChoiceItem & { enabled: boolean })[] }
  | { kind: 'damage'; attackerId: number; blockerIds: number[]; damage: number; defender: EntityRef | null; overrideOrder: boolean; maySkip: boolean }
  | { kind: 'amount'; sourceCardId: number | null; amount: number; atLeastOne: boolean; label: string; items: ChoiceItem[] }
  | { kind: 'arrange'; title: string; cardIds: number[]; manipulableIds: number[]; rest?: number; toTop: boolean; toBottom: boolean; toAnywhere: boolean }
)

export type ServerMessage =
  | { t: 'hello'; version: number; caps?: string[]; inMatch: boolean; seat?: number; who?: string; ticket?: string; returnUrl?: string }
  // The match this seat belonged to is over (connected after it ended).
  | { t: 'ended'; summary?: string }
  | {
      t: 'state'; seq: number; full: boolean; game?: GameWire; players?: PlayerDto[]; cards?: CardDto[]
      removedCards?: number[]; stack?: StackItemDto[]; combat?: CombatDto | null
      logAppend?: LogEntry[]; logReset?: true
    }
  | { t: 'prompt'; playerId: number; message: string; cardId: number | null }
  | { t: 'buttons'; playerId: number; ok: { label: string; enabled: boolean }; cancel: { label: string; enabled: boolean }; focusOk: boolean; trigger?: number; next?: PhaseName }
  | { t: 'selectables'; cardIds: number[]; playerIds?: number[]; min: number; max: number }
  | { t: 'highlight'; entities: EntityRef[]; on: boolean }
  | { t: 'playable'; cardIds: number[] }
  // stackId: a stack item the notice is about (a pass ahead cancelled by it), to point at.
  | { t: 'notice'; level: 'info' | 'error' | 'flash'; title: string; message: string; stackId?: number }
  // A public card's total crossed a tier. `value` is the tier (the highest, if the jump skipped some).
  | { t: 'milestone'; seat: number; cardId: number; card: string; stat: CardStatName; value: number }
  | { t: 'reveal'; title: string; cardIds: number[] }
  | Ask
  | { t: 'gameOver'; winner: string | null; summary: string }
  // The server passes priority for you in `seconds` unless you act (null: no timer). Cap timer.respond.
  | { t: 'timer'; seconds: number | null }
  // Someone else's spell or ability on top of the stack (stackId) would take these permanents of yours (a wipe,
  // removal), or targets you or yours ("you", "your X"). No stackId: nothing threatens you now. Never timed.
  | { t: 'threat'; stackId?: number; cardIds?: number[]; targeting?: string | null }
  // Passing ahead: while someone else has priority, whether you may pass now for `round` (open) and have (passed).
  | { t: 'ahead'; round: number; open: boolean; passed: boolean }
  | { t: 'undoPoints'; points: UndoPoint[] } // the game's history, newest first, for the undo dialog
  | { t: 'undo'; request?: UndoRequest } // the open undo request, if any (none: closed or done)
  // This seat's "pass until …" (cap autopass): what it waits for, whether you hold priority after your own spells,
  // and why the last one ended early (with the stack item to point at).
  | { t: 'autopass'; yield: YieldDto | null; hold: boolean; stopped?: string; stackId?: number }
  // The optional triggers this seat has answered for good, and which of its cards have each now (cap triggers).
  | { t: 'triggers'; always: AlwaysDto[] }
  | AssistMessage
  | { t: 'error'; message: string }

export type YieldKind = 'turn' | 'nextTurn' | 'endStep' | 'stack'
// A point of the game's history (docs/UNDO.md): who was about to act, when, and what happened after it.
export type UndoPoint = { id: number; turn: number; phase: PhaseName | ''; active: number; priority: number; after: LogEntry[] }
// waiting: the human seats yet to accept; approved: everyone did, it happens at the next priority (waitingOn: a seat
// making another choice first)
export type UndoRequest = { id: number; by: number; turn?: number; phase?: PhaseName | ''; active?: number; priority?: number; waiting: number[]; approved: boolean; waitingOn?: number; running?: true }

// `id` is the one `buttons.trigger` gives while it's being asked; `card` and `text` are the trigger's.
export type AlwaysDto = { id: number; card: string; text: string; yes: boolean; cardIds: number[] }

export type YieldDto = { kind: YieldKind; label: string; playerId?: number }

export type ManaColor = keyof ManaPool

export type ClientMessage =
  | { t: 'selectCard'; cardId: number; others?: number[]; shift: boolean; button: number }
  | { t: 'selectPlayer'; playerId: number; shift: boolean; button: number }
  | { t: 'ok' }
  | { t: 'moreTime' } // "In response": stop the respond timer
  | { t: 'passAhead'; round: number } // pass now for the round you were shown; refused once it's over
  | { t: 'unpassAhead' }
  | { t: 'yield'; kind: YieldKind; playerId?: number } // pass until …; endStep names an opponent
  | { t: 'unyield' } // stop passing
  | { t: 'holdPriority'; on: boolean } // ask after your own spells and abilities too
  | { t: 'trigger'; id: number; answer: 'yes' | 'no' | 'ask' } // always yes / always no to the one being asked; ask again
  | { t: 'cancel' }
  | { t: 'answer'; id: number; value: unknown }
  | { t: 'useMana'; color: ManaColor }
  | { t: 'undoPoints' } // the history, for the undo dialog
  | { t: 'undoTo'; id: number } // ask to rewind there; the other human seats must accept
  | { t: 'undoAnswer'; id: number; accept: boolean }
  | { t: 'undoWithdraw' }
  | { t: 'concede' }
  | { t: 'alphaStrike' }
  | { t: 'reorderHand'; cardId: number; index: number }
  | { t: 'takeOver'; playerId: number }

// What the page sends by itself, never as a player's action (telemetry.ts). Only with cap `telemetry`.
export type BackgroundMessage =
  | { t: 'telemetry'; events: TelemetryEvent[] }
  | { t: 'ping'; id: number }

// The answer to a ping. Not a ServerMessage: it isn't part of the game's stream, and the store never sees it.
export type PongMessage = { t: 'pong'; id: number }

// at_ms: the browser's clock (epoch ms) when it happened. A field with nothing to say is left out.
export type TelemetryEvent = { at_ms: number } & (
  | { ev: 'fe.load'; load_ms?: number; state_ms: number; build: string; w: number; h: number; discord: boolean }
  | { ev: 'fe.ws_close'; code: number; open_s: number; hidden: boolean }
  | { ev: 'fe.ws_open'; down_s: number; attempts: number }
  | { ev: 'fe.min'; clicks: number; click_p50_ms?: number; click_p95_ms?: number; no_reply: number; rtt_p95_ms?: number; long_ms?: number }
  | { ev: 'fe.slow'; ms: number; type: string; turn?: number }
  | { ev: 'fe.err'; name: string; at?: string; build: string }
)
