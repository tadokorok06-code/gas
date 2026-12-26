export interface VideoCard {
  videoId: string;
  title: string;
  channelName: string;
  channelId: string;
  channelAvatar: string;
  views: string;
  published: string;
  duration: string;
  isLive: boolean;
  isShort?: boolean;
  thumbnail: string;
}

export interface StreamTrack {
  url: string;
  proxiedUrl?: string;
  audioUrl?: string;
  proxiedAudioUrl?: string;
  label: string;
  height: number;
  hasAudio: boolean;
  bitrate?: number;
  codecScore?: number;
  isAudioOnly?: boolean;
  isHls?: boolean;
  clientKey?: string;
}

export interface StreamInfo {
  videoId: string;
  clientKey: string;
  resolveMs: number;
  videoDetails: {
    title?: string;
    author?: string;
    channelId?: string;
    viewCount?: string;
    lengthSeconds?: string;
    shortDescription?: string;
    isLiveContent?: boolean;
  };
  hlsManifestUrl: string;
  proxiedHlsManifestUrl: string;
  fastHlsManifestUrl?: string;
  combined: StreamTrack[];
  hqList: StreamTrack[];
  audioList: StreamTrack[];
  diag: string;
}

export interface WatchMeta {
  title: string;
  author: string;
  authorChannelId: string;
  authorAvatar: string;
  subscriberCount: string;
  likeCount: string;
  views: string;
  dateText: string;
  description: string;
  commentToken: string;
  relatedToken: string;
  related: VideoCard[];
}

export interface CommentItem {
  id: string;
  author: string;
  authorId: string;
  authorAvatar: string;
  published: string;
  text: string;
  likes: string;
  replyCount: string;
  replyToken: string;
}

export interface ChannelTab {
  title: string;
  params: string;
  selected: boolean;
}

export interface ChannelData {
  info: {
    channelId: string;
    title: string;
    handle: string;
    subscribers: string;
    videoCount: string;
    description: string;
    avatar: string;
    banner: string;
    tabs: ChannelTab[];
    activeParams: string;
  };
  videos: VideoCard[];
  nextToken: string;
}

export type PlaybackMode = 'hls';

export type AppRoute = 'home' | 'shorts' | 'watch' | 'channel' | 'search' | 'see' | 'nico' | 'pixiv' | 'history' | 'liked';

export interface PixivArtwork {
  id: string;
  title: string;
  userName: string;
  userId: string;
  thumbnail: string;
  originalUrl?: string;
  width: number;
  height: number;
  pageCount: number;
  tags: string[];
  createDate: string;
  rank?: number;
}

export interface PixivDetail {
  id: string;
  title: string;
  description: string;
  userName: string;
  userId: string;
  tags: string[];
  pages: string[];
  width: number;
  height: number;
  likeCount: number;
  bookmarkCount: number;
  viewCount: number;
  createDate: string;
}

export interface NicoVideo {
  id: string;
  title: string;
  description: string;
  views: number;
  comments: number;
  mylists: number;
  likes: number;
  durationSeconds: number;
  thumbnail: string;
  publishedAt: string;
  categoryTags?: string;
}

export interface NicoQuality {
  id: string;
  label: string;
  bitRate: number;
  width?: number;
  height?: number;
  isAvailable: boolean;
}

export interface NicoWatchData {
  id: string;
  title: string;
  description: string;
  tags: string[];
  views: number;
  comments: number;
  mylists: number;
  likes: number;
  durationSeconds: number;
  publishedAt: string;
  thumbnail: string;
  watchUrl: string;
  owner: {
    id: string;
    name: string;
    iconUrl: string;
  };
  videoQualities: NicoQuality[];
  audioQualities: NicoQuality[];
  hasHls: boolean;
}

export interface NicoComment {
  id: string;
  body: string;
  vposMs: number;
  postedAt: string;
  nicoruCount: number;
  fork: string;
  color: string;
  pos: 'naka' | 'ue' | 'shita';
  size: 'big' | 'medium' | 'small';
}

export interface NicoStreamInfo {
  id: string;
  sessionId: string;
  hlsManifestUrl: string;
  activeVideoId: string;
  activeAudioId: string;
  videoQualities: NicoQuality[];
  audioQualities: NicoQuality[];
}

export type RegionKey = 'JP|ja' | 'US|en' | 'KR|ko' | 'GB|en' | 'TW|zh-TW';

export interface DdgSearchResult {
  title: string;
  url: string;
  domain: string;
  snippet: string;
}

export interface DdgSearchResponse {
  query: string;
  instantTitle?: string;
  instantAbstract?: string;
  instantUrl?: string;
  results: DdgSearchResult[];
  page: number;
  hasNext: boolean;
}

export interface HistoryEntry {
  videoId: string;
  title: string;
  channelName: string;
  channelId: string;
  thumbnail: string;
  duration: string;
  watchedAt: number;
}
