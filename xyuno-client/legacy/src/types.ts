export type Page = string;
export type Target = { page: Page; id?: string; tab?: string; entry?: 'top' | 'latest'; draft?: boolean };
export type ArtworkCrop = { x: number; y: number; zoom: number };
export type RoleArtwork = { cover?: ArtworkCrop; avatar?: { imageId: string; crop: ArtworkCrop; origin: 'cover' | 'manual' }; holo?: boolean };
export interface PureChatOptions {
  enabled: boolean;
  supplementalDescription: boolean;
  beforeStatus: boolean;
  afterStatus: boolean;
}
/** Browser observation window; durable tasks continue on the server. */
export const TASK_WAIT_TIMEOUT_MS = 180000;
/** Delay before a normal wait is described as busy in the UI. */
export const TASK_BUSY_GRACE_MS = 4000;
export interface RolePresentation {
  version?: 2;
  runtime?: 'isolated';
  shell?: 'none' | 'panel';
  before?: string;
  after?: string;
  showcase?: string;
  css?: string;
}
export interface RoleCard {
  /** Runtime-only operator promotion marker; never part of author content. */
  featured?: boolean;
  artwork?: RoleArtwork;
  id: string;
  /** Read-only provenance; conversation copies are not author drafts. */
  sourcePublicationId?: string;
  name: string;
  /** Public work title remains name; the character has an independent identity. */
  characterName?: string;
  age?: number;
  outputRules?: string;
  backgroundImageId?: string;
  voiceConfigurationId?: string;
  statusBarMode?: 'unified';
  storyTags?: string[];
  authorNote?: string;
  thinkingPhrases?: string[];
  cardType?: 'single' | 'story' | 'multi' | 'tool' | 'simulator';
  source?: 'original' | 'adapted';
  player?: { name?: string; gender?: 'unspecified' | 'female' | 'male' | 'other'; description?: string };
  supportingRoles?: Array<{ id: string; name: string; age?: number; description: string }>;
  storyTitle?: string;
  plotRules?: string;
  replyStyle?: string;
  /** Whether assistant replies may expose a separate, non-spoken inner OS. */
  innerOs?: boolean;
  pureChat?: PureChatOptions;
  displayRules?: Array<{ id: string; name: string; pattern: string; replacement: string; flags: string; enabled: boolean }>;
  commands?: Array<{ id: string; label: string; text: string }>;
  subtitle: string;
  introduction: string;
  tags: string[];
  categories?: string[];
  cover: string;
  imageId?: string;
  identity: string;
  personality: string;
  scenario: string;
  opening: string;
  before: string;
  after: string;
  presentation?: RolePresentation;
  configurationId: string;
  allowStories: boolean;
  variables?: Record<string, {
    label?: string;
    type: 'string' | 'number' | 'integer' | 'boolean';
    default?: string | number | boolean;
    description?: string;
    min?: number;
    max?: number;
    enum?: Array<string | number | boolean>;
    mutable?: boolean;
  }>;
  contextPolicy?: {
    compressionTrigger?: number;
    compressionTarget?: number;
    recentTurns?: number;
    recentMessages?: number;
    maxInput?: number;
    summaryTrigger?: number;
  };
  version: number;
  updatedAt: string;
}
export interface Chapter {
  id: string;
  title: string;
  text: string;
  updatedAt: string;
}
export interface Story {
  id: string;
  name: string;
  subtitle: string;
  introduction: string;
  tags: string[];
  cover: string;
  imageId?: string;
  opening: string;
  prompt: string;
  castIds: string[];
  chapters: Chapter[];
  updatedAt: string;
  builtIn?: boolean;
}
export interface Message {
  id: string;
  seq?: number;
  role: 'user' | 'assistant' | 'narrator';
  text: string;
  at: string;
  candidates?: string[];
  selectedCandidate?: number;
  candidateIds?: string[];
  requestId?: string;
  /** Presentation-only inner monologue. It is never sent to TTS or context. */
  innerOs?: string;
  stateSnapshot?: {
    variables?: Record<string, string | number | boolean>;
    [key: string]: unknown;
  };
}
export interface Session {
  memoriesState?: 'unloaded' | 'loading' | 'loaded' | 'error';
  memoriesError?: string;
  id: string;
  contentId: string;
  kind: 'role' | 'story';
  title: string;
  cover: string;
  imageId?: string;
  prompt: string;
  configurationId: string;
  conversationId: string;
  model?: string;
  revision: number;
  messages: Message[];
  /** Older persisted messages are fetched only on demand. */
  historyBefore?: number | null;
  historyLoaded?: boolean;
  summary: string;
  /** Committed memory-discard notice; never participates in model context. */
  memoryNoticeId?: string;
  memoryNoticeReason?: 'moderation' | 'compression_failed';
  compressionNoticeId?: string;
  choices: string[];
  maskId: string;
  audio: boolean;
  updatedAt: string;
  unread: boolean;
  pending?: string;
  pendingText?: string;
  pendingRequestId?: string;
  /** Exact idempotent turn envelope retained until the server confirms it. */
  pendingSubmission?: {
    expected_revision: number;
    input: { text?: string; audio?: string };
    audio: boolean;
  };
  /** Client-side start time for the current durable generation task. */
  pendingStartedAt?: number;
  /** A durable client notice retained after the local wait window expires. */
  pendingNotice?: '正忙' | '超时';
  status: 'idle' | 'running' | 'uncertain';
  scroll: number;
  checkpoint?: number;
  lastTask?: Record<string, any> | null;
  chapters?: Chapter[];
  roleSnapshot?: {
    authorNote?: string;
    thinkingPhrases?: string[];
    artwork?: RoleArtwork;
    imageId?: string;
    name: string;
    backgroundImageId?: string;
    voiceConfigurationId?: string;
    characterName?: string;
    displayRules?: RoleCard['displayRules'];
    commands?: RoleCard['commands'];
    presentation?: RolePresentation;
    variables?: RoleCard['variables'];
    innerOs?: boolean;
    pureChat?: PureChatOptions;
  };
  appearance?: { background_asset_id?: string; update_notice?: { disabled: boolean; dismissed: string } };
  chatOptions?: PureChatOptions;
  appearanceRevision?: number;
}
export interface Mask {
  id: string;
  name: string;
  description: string;
  avatarImageId?: string;
}
export interface Memory {
  id: string;
  roleId: string;
  text: string;
  category: string;
  enabled: boolean;
  sourceSessionId?: string;
  sourceMessageIds: string[];
  updatedAt: string;
}
export interface Album {
  id: string;
  name: string;
  description: string;
}
export interface Collection {
  contentId: string;
  kind: 'role' | 'story';
  albumId: string;
  at: string;
}
export interface Preferences {
  player?: RoleCard['player'];
  hue: number;
  saturation: number;
  mode: 'light' | 'dark';
  fontSize: number;
  glass: number;
  replyHints: boolean;
  quickInput: boolean;
  reducedMotion: boolean;
  tilt: boolean;
  background: string;
}
export interface Workspace {
  version: 2;
  roles: RoleCard[];
  stories: Story[];
  sessions: Session[];
  masks: Mask[];
  memories: Memory[];
  albums: Album[];
  collections: Collection[];
  drafts: Record<string, unknown>;
  profile: { name: string; bio: string; avatar: string };
  preferences: Preferences;
}
export interface Configuration {
  id: string;
  voice?: string;
  name?: string;
  available: boolean;
  application_characters?: number;
  [key: string]: unknown;
}
export interface Capabilities {
  audio_input?: boolean;
  audio_output?: boolean;
  models?: string[];
  limits?: Record<string, number | string>;
  [key: string]: unknown;
}
export interface Generation {
  conversationId: string;
  revision: number;
  text: string;
  requestId: string;
  transcript?: string;
}
