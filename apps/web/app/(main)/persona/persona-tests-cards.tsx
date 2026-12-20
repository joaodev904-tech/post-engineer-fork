'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { useI18n } from '@/lib/i18n/provider';
import type { TranslationKey } from '@/lib/i18n';
import type { ExperimentArm, ExperimentMetric, ExperimentResult, ExperimentTest, ExperimentVariable } from '@/lib/contracts/experiment-tests';
import type { EndedTest, RunningTest, TestProposalLink } from '@/lib/contracts/experiment-tests-overview';
import type { PersonaBibleLayer } from '@/lib/contracts/persona-bible';
import type { OwnerDecision } from '@/lib/persona-bible-proposals-api';
import { personaKitHref } from '@/lib/persona-kit';
import { Badge } from '@/components/ui/badge';

const VARIABLE_LABELS: Record<ExperimentVariable, TranslationKey> = {
  hook: 'personaTests.variableHook',
  thumbnail: 'personaTests.variableThumbnail',
  title: 'personaTests.variableTitle',
};

const UNIT_LABELS: Record<ExperimentMetric, TranslationKey> = {
  views_lift: 'personaTests.unitViews',
  retention: 'personaTests.unitRetention',
  thumbnail_ctr: 'personaTests.unitThumbnailCtr',
};

const RESULT_LABELS: Record<ExperimentResult['label'], TranslationKey> = {
  clear: 'personaTests.labelClear',
  indicative: 'personaTests.labelIndicative',
  no_signal: 'personaTests.labelNoSignal',
  insufficient: 'personaTests.labelInsufficient',
};

const LAYER_LABELS: Record<PersonaBibleLayer, TranslationKey> = {
  core: 'personaTests.layerCore',
  style: 'personaTests.layerStyle',
};

const ACTION_CLASS = 'inline-flex min-h-11 items-center text-sm font-semibold underline-offset-2 hover:underline disabled:cursor-not-allowed disabled:opacity-60';

function shown(value: number | null): string {
  return value === null ? '-' : String(value);
}

function variantName(test: ExperimentTest, arm: ExperimentArm): string {
  return arm === 'a' ? test.variantA.name : test.variantB.name;
}

function TestHeader({ test }: { test: ExperimentTest }) {
  const { t } = useI18n();
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="muted">{t(VARIABLE_LABELS[test.variable])}</Badge>
        <span className="text-xs text-muted-text">{t('personaTests.account', { account: test.accountId })}</span>
      </div>
      <p className="text-sm font-semibold text-ink">{test.hypothesis}</p>
    </div>
  );
}

function Variant({ label, name, description, footer }: { label: string; name: string; description: string; footer?: ReactNode }) {
  return (
    <div className="rounded-lg border border-line p-2.5">
      <p className="text-xs font-semibold text-muted-text">{label}</p>
      <p className="text-sm font-medium text-ink">{name}</p>
      <p className="text-xs text-ink-soft">{description}</p>
      {footer}
    </div>
  );
}

function ArmProgress({ posts, target, testId }: { posts: number; target: number; testId: string }) {
  const { t } = useI18n();
  return (
    <div className="mt-2 space-y-1">
      <div className="h-1.5 overflow-hidden rounded-full bg-sunken">
        <div className="h-full rounded-full bg-accent" style={{ width: `${Math.min(100, (posts / target) * 100)}%` }} />
      </div>
      <p className="text-xs text-muted-text" data-testid={testId}>
        {t('personaTests.armPosts', { posts: String(posts), target: String(target) })}
      </p>
    </div>
  );
}

function Difference({ result }: { result: ExperimentResult }) {
  const { t } = useI18n();
  if (result.difference === null) return null;
  return (
    <p className="text-xs text-ink-soft">
      {t('personaTests.difference', { difference: String(result.difference), unit: t(UNIT_LABELS[result.metric]) })}
    </p>
  );
}

function PartialResult({ running }: { running: RunningTest }) {
  const { t } = useI18n();
  const { partial, test } = running;
  let summary = t('personaTests.partialNone');
  if (partial.pairs > 0) {
    summary = partial.leader === null
      ? t('personaTests.partialTie', { pairs: String(partial.pairs) })
      : t('personaTests.partialLeader', { arm: variantName(test, partial.leader), pairs: String(partial.pairs) });
  }
  return (
    <div className="space-y-1 rounded-lg bg-surface p-2.5" data-testid={`persona-test-partial-${test.id}`}>
      <p className="text-xs font-semibold text-ink">{t('personaTests.partialTitle')}</p>
      <p className="text-sm text-ink">{summary}</p>
      <Difference result={partial} />
      <p className="text-xs text-warning">{t('personaTests.partialEarly')}</p>
    </div>
  );
}

export function RunningTestCard({ running, busy, onStop }: { running: RunningTest; busy: boolean; onStop: (test: ExperimentTest) => void }) {
  const { t } = useI18n();
  const { test, posts, nextArm } = running;
  return (
    <li className="space-y-3 rounded-xl border border-line p-3" data-testid={`persona-test-running-${test.id}`}>
      <TestHeader test={test} />
      <div className="grid gap-2 sm:grid-cols-2">
        <Variant
          label={t('personaTests.variantA')}
          name={test.variantA.name}
          description={test.variantA.description}
          footer={<ArmProgress posts={posts.a} target={test.targetPerVariant} testId={`persona-test-posts-a-${test.id}`} />}
        />
        <Variant
          label={t('personaTests.variantB')}
          name={test.variantB.name}
          description={test.variantB.description}
          footer={<ArmProgress posts={posts.b} target={test.targetPerVariant} testId={`persona-test-posts-b-${test.id}`} />}
        />
      </div>
      <p className="text-sm text-ink" data-testid={`persona-test-next-${test.id}`}>
        {nextArm === null ? t('personaTests.nextArmNone') : t('personaTests.nextArm', { arm: nextArm.toUpperCase() })}
      </p>
      <PartialResult running={running} />
      <button
        type="button"
        onClick={() => onStop(test)}
        disabled={busy}
        data-testid={`persona-test-stop-${test.id}`}
        className={`${ACTION_CLASS} text-destructive`}
      >
        {t('personaTests.stop')}
      </button>
    </li>
  );
}

function statusKey(test: ExperimentTest): TranslationKey {
  if (test.status === 'finished') return 'personaTests.statusFinished';
  return test.stoppedBy === 'agent' ? 'personaTests.statusStoppedAgent' : 'personaTests.statusStoppedOwner';
}

function FinalResult({ test }: { test: ExperimentTest }) {
  const { t } = useI18n();
  const result = test.result;
  if (result === null) return <p className="text-sm text-muted-text">{t('personaTests.stoppedNoResult')}</p>;
  return (
    <div className="space-y-1" data-testid={`persona-test-result-${test.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={result.label === 'clear' ? 'success' : 'muted'}>{t(RESULT_LABELS[result.label])}</Badge>
        <span className="text-sm text-ink">
          {result.leader === null ? t('personaTests.noWinner') : t('personaTests.winner', { variant: variantName(test, result.leader) })}
        </span>
      </div>
      <Difference result={result} />
      <p className="text-xs text-muted-text">
        {t('personaTests.medians', { a: shown(result.arms.a.median), b: shown(result.arms.b.median) })}
      </p>
    </div>
  );
}

function MemoryLine({ personaId, memoryId }: { personaId: string; memoryId: string | null }) {
  const { t } = useI18n();
  if (memoryId === null) return <p className="text-xs text-muted-text">{t('personaTests.memoryMissing')}</p>;
  return (
    <p className="text-xs text-ink">
      {t('personaTests.memorySaved')}{' '}
      <Link
        href={`${personaKitHref(personaId, 'identidade')}#persona-memory-${encodeURIComponent(memoryId)}`}
        data-testid={`persona-test-memory-${memoryId}`}
        className="font-semibold text-accent underline-offset-2 hover:underline"
      >
        {t('personaTests.memoryOpen')}
      </Link>
    </p>
  );
}

interface BibleLineProps {
  proposal: TestProposalLink | null;
  busy: boolean;
  onDecide: (decision: OwnerDecision) => void;
}

function BibleLine({ proposal, busy, onDecide }: BibleLineProps) {
  const { t } = useI18n();
  if (proposal === null) return <p className="text-xs text-muted-text">{t('personaTests.bibleUnchanged')}</p>;
  if (proposal.status === 'rejected') return <p className="text-xs text-muted-text">{t('personaTests.bibleRejected')}</p>;
  if (proposal.status === 'applied') {
    return (
      <p className="text-xs text-success" data-testid={`persona-test-bible-applied-${proposal.id}`}>
        {proposal.appliedVersion === null
          ? t('personaTests.bibleApplied')
          : t('personaTests.bibleAppliedVersion', { version: String(proposal.appliedVersion) })}
      </p>
    );
  }
  return (
    <div className="space-y-1" data-testid={`persona-test-bible-pending-${proposal.id}`}>
      <p className="text-xs text-ink">{t('personaTests.biblePending', { layer: t(LAYER_LABELS[proposal.layer]) })}</p>
      <div className="flex flex-wrap gap-4">
        <button
          type="button"
          onClick={() => onDecide({ id: proposal.id, approve: true })}
          disabled={busy}
          data-testid={`persona-test-apply-${proposal.id}`}
          className={`${ACTION_CLASS} text-accent`}
        >
          {t('personaTests.apply')}
        </button>
        <button
          type="button"
          onClick={() => onDecide({ id: proposal.id, approve: false })}
          disabled={busy}
          data-testid={`persona-test-discard-${proposal.id}`}
          className={`${ACTION_CLASS} text-muted-text`}
        >
          {t('personaTests.discard')}
        </button>
      </div>
    </div>
  );
}

export function EndedTestCard({ ended, personaId, busy, onDecide }: { ended: EndedTest; personaId: string } & Omit<BibleLineProps, 'proposal'>) {
  const { t } = useI18n();
  const { test } = ended;
  return (
    <li className="space-y-2 rounded-xl border border-line p-3" data-testid={`persona-test-ended-${test.id}`}>
      <TestHeader test={test} />
      <p className="text-xs font-semibold text-muted-text">{t(statusKey(test))}</p>
      <p className="text-xs text-ink-soft">
        {t('personaTests.variantA')}: {test.variantA.name} · {t('personaTests.variantB')}: {test.variantB.name}
      </p>
      <FinalResult test={test} />
      <MemoryLine personaId={personaId} memoryId={ended.memoryId} />
      <BibleLine proposal={ended.proposal} busy={busy} onDecide={onDecide} />
    </li>
  );
}

export function QueuedTestItem({ test, position }: { test: ExperimentTest; position: number }) {
  const { t } = useI18n();
  return (
    <li className="space-y-1 rounded-xl border border-line p-3" data-testid={`persona-test-queued-${test.id}`}>
      <p className="text-xs text-muted-text">{t('personaTests.queuePosition', { position: String(position) })}</p>
      <TestHeader test={test} />
      <p className="text-xs text-ink-soft">
        {t('personaTests.variantA')}: {test.variantA.name} · {t('personaTests.variantB')}: {test.variantB.name}
      </p>
    </li>
  );
}
