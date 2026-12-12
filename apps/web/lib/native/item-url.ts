import type { NativeNetwork } from '@/lib/native/types';

const YOUTUBE_ITEM_URL = 'https://www.youtube.com/watch?v=';
const FACEBOOK_ITEM_URL = 'https://www.facebook.com/';
const FANVUE_ITEM_URL = 'https://www.fanvue.com/posts/';

const ITEM_URL: Record<NativeNetwork, (remoteId: string) => string> = {
  youtube: (remoteId) => YOUTUBE_ITEM_URL + encodeURIComponent(remoteId),
  facebook: (remoteId) => FACEBOOK_ITEM_URL + encodeURIComponent(remoteId),
  fanvue: (remoteId) => FANVUE_ITEM_URL + encodeURIComponent(remoteId),
};

export function nativeItemUrl(network: NativeNetwork, remoteId: string): string {
  return ITEM_URL[network](remoteId);
}
