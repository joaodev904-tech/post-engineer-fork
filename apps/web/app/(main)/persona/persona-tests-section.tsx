'use client';

import { useState, type ReactNode } from 'react';
import { useI18n } from '@/lib/i18n/provider';
import type { ExperimentTest } from '@/lib/contracts/experiment-tests';
import type { OwnerDecision } from '@/lib/persona-bible-proposals-api';
import { useCurrentTestsQuery, useDecideTestProposalMutation, useEndedTestsQuery, useStopTestMutation } from '@/lib/experiment-tests-api';
import { Card } from '@/components/ui/card';
import { SectionHeader } from '@/components/ui/section-header';
import { InlineFieldError } from '@/components/ui/form-field';
import ConfirmDialog from '@/components/ui/confirm-dialog';
import { EndedTestCard, QueuedTestItem, RunningTestCard } from './persona-tests-cards';

const LINK_CLASS = 'inline-flex min-h-11 items-center text-sm font-semibold text-accent underline-offset-2 hover:underline disabled:cursor-not-allowed disabled:opacity-60';

interface QueryState {
  isPending: boolean;
  isError: boolean;
  isFetching: boolean;
  refetch: () => Promise<unknown>;
}

function QueryStatus({ query, emptyText, emptyTestId, empty }: { query: QueryState; emptyText: string; emptyTestId: string; empty: boolean }) {
  const { t } = useI18n();
  if (query.isPending) return <p className="text-sm text-muted-text">{t('personaTests.loading')}</p>;
  if (query.isError) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <InlineFieldError message={t('personaTests.loadError')} />
        <button type="button" onClick={() => void query.refetch()} disabled={query.isFetching} className={LINK_CLASS}>
          {t('personaTests.retry')}
        </button>
      </div>
    );
  }
  if (empty) return <p className="text-sm text-muted-text" data-testid={emptyTestId}>{emptyText}</p>;
  return null;
}

function Block({ title, testId, children }: { title: string; testId: string; children: ReactNode }) {
  return (
    <Card as="section" className="space-y-3" data-testid={testId}>
      <SectionHeader size="card" title={title} />
      {children}
    </Card>
  );
}

function CurrentBlocks({ personaId, ended }: { personaId: string; ended: ReactNode }) {
  const { t } = useI18n();
  const current = useCurrentTestsQuery(personaId);
  const stopTest = useStopTestMutation(personaId);
  const [stopping, setStopping] = useState<ExperimentTest | null>(null);
  const [stopFailed, setStopFailed] = useState(false);
  const running = current.data?.running ?? null;
  const queued = current.data?.queued ?? null;

  const confirmStop = () => {
    if (stopping === null) return;
    const id = stopping.id;
    setStopping(null);
    setStopFailed(false);
    stopTest.mutate(id, { onError: () => setStopFailed(true) });
  };

  return (
    <>
      <Block title={t('personaTests.runningTitle')} testId="persona-tests-running">
        <QueryStatus query={current} empty={running !== null && running.length === 0} emptyText={t('personaTests.runningEmpty')} emptyTestId="persona-tests-running-empty" />
        {running !== null && running.length > 0 ? (
          <ul className="space-y-3">
            {running.map((item) => (
              <RunningTestCard key={item.test.id} running={item} busy={stopTest.isPending} onStop={setStopping} />
            ))}
          </ul>
        ) : null}
        {stopFailed ? <InlineFieldError message={t('personaTests.stopError')} /> : null}
      </Block>
      {ended}
      <Block title={t('personaTests.queuedTitle')} testId="persona-tests-queued">
        <QueryStatus query={current} empty={queued !== null && queued.length === 0} emptyText={t('personaTests.queuedEmpty')} emptyTestId="persona-tests-queued-empty" />
        {queued !== null && queued.length > 0 ? (
          <ol className="space-y-2">
            {queued.map((test, index) => (
              <QueuedTestItem key={test.id} test={test} position={index + 1} />
            ))}
          </ol>
        ) : null}
      </Block>
      <ConfirmDialog
        open={stopping !== null}
        onClose={() => setStopping(null)}
        onConfirm={confirmStop}
        title={t('personaTests.stop')}
        body={t('personaTests.stopConfirm')}
        detail={stopping?.hypothesis}
        tone="destructive"
        cancelLabel={t('personaTests.cancel')}
        confirmLabel={t('personaTests.stopYes')}
        pending={stopTest.isPending}
      />
    </>
  );
}

function EndedBlock({ personaId }: { personaId: string }) {
  const { t } = useI18n();
  const ended = useEndedTestsQuery(personaId);
  const decide = useDecideTestProposalMutation(personaId);
  const [deciding, setDeciding] = useState<OwnerDecision | null>(null);
  const [decideFailed, setDecideFailed] = useState(false);
  const tests = ended.data?.pages.flatMap((page) => page.tests) ?? null;

  const confirmDecision = () => {
    if (deciding === null) return;
    const decision = deciding;
    setDeciding(null);
    setDecideFailed(false);
    decide.mutate(decision, { onError: () => setDecideFailed(true) });
  };

  return (
    <Block title={t('personaTests.endedTitle')} testId="persona-tests-ended">
      <QueryStatus query={ended} empty={tests !== null && tests.length === 0} emptyText={t('personaTests.endedEmpty')} emptyTestId="persona-tests-ended-empty" />
      {tests !== null && tests.length > 0 ? (
        <ul className="space-y-3">
          {tests.map((item) => (
            <EndedTestCard key={item.test.id} ended={item} personaId={personaId} busy={decide.isPending} onDecide={setDeciding} />
          ))}
        </ul>
      ) : null}
      {decideFailed ? <InlineFieldError message={t('personaTests.decisionError')} /> : null}
      {ended.hasNextPage ? (
        <button
          type="button"
          onClick={() => void ended.fetchNextPage()}
          disabled={ended.isFetchingNextPage}
          data-testid="persona-tests-load-more"
          className={LINK_CLASS}
        >
          {ended.isFetchingNextPage ? t('personaTests.loadingMore') : t('personaTests.loadMore')}
        </button>
      ) : null}
      <ConfirmDialog
        open={deciding !== null}
        onClose={() => setDeciding(null)}
        onConfirm={confirmDecision}
        title={deciding?.approve === false ? t('personaTests.discard') : t('personaTests.apply')}
        body={deciding?.approve === false ? t('personaTests.discardConfirm') : t('personaTests.applyConfirm')}
        tone={deciding?.approve === false ? 'destructive' : 'default'}
        cancelLabel={t('personaTests.cancel')}
        confirmLabel={t('personaTests.confirmYes')}
        pending={decide.isPending}
      />
    </Block>
  );
}

export function PersonaTestsSection({ personaId }: { personaId: string }) {
  const { t } = useI18n();
  return (
    <div className="mx-auto max-w-4xl space-y-5" data-testid="persona-tests">
      <p className="text-sm text-muted-text">{t('personaTests.note')}</p>
      <CurrentBlocks personaId={personaId} ended={<EndedBlock personaId={personaId} />} />
    </div>
  );
}
