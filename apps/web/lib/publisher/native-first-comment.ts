import type { FirstCommentWarningCode } from '@/lib/contracts/first-comment';
import { isCommentProvider } from '@/lib/contracts/providers';
import { attemptFirstComment } from '@/lib/first-comment/attempt';
import type { NativeAdapter, NativeTarget } from '@/lib/native/adapter';
import type { NativeFirstComment, NativeState } from '@/lib/native/types';

export interface NativeFirstCommentInput {
  adapter: NativeAdapter;
  native: NativeState;
  target: NativeTarget;
  accountId: string;
  text: string | null;
  record: (result: NativeFirstComment) => void;
}

export async function postNativeFirstComment(input: NativeFirstCommentInput): Promise<FirstCommentWarningCode[]> {
  const { adapter, native, target, text } = input;
  const post = adapter.postFirstComment;
  if (text === null || post === undefined) return [];
  if (!isCommentProvider(native.network)) return [];
  if (native.firstComment !== undefined) return [];
  const { warnings } = await attemptFirstComment(
    { provider: native.network, accountId: input.accountId, text },
    async (comment) => {
      await post.call(adapter, target, comment);
      return 'posted';
    },
  );
  if (warnings === undefined) {
    input.record('posted');
    return [];
  }
  input.record('failed');
  return warnings;
}
