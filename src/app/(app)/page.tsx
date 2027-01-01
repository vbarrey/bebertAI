import type { Metadata } from "next";
import Link from "next/link";
import { formatDistanceToNow } from "date-fns";
import { fr } from "date-fns/locale";
import { Check, Clock3, FolderPlus } from "lucide-react";

import { Bebert } from "@/components/brand/Bebert";
import { HomeImport, ReadingRefresh } from "@/components/home/HomeImport";
import { HomeQuestion } from "@/components/home/HomeQuestion";
import { sourceStatus, type SourceStatus } from "@/components/home/source-status";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { TruncatedText } from "@/components/ui/truncated-text";
import { getGoogleDriveConnection } from "@/lib/google-drive/auth";
import { createProject } from "@/lib/mutations/projects";
import { getPipelineConfig } from "@/lib/pipeline/runtime";
import { getChatModelOptions } from "@/lib/queries/chat-models";
import { getRecentConversations, getSidebarTree } from "@/lib/queries/conversation";
import { getDocumentStats } from "@/lib/queries/document";
import { getProjects } from "@/lib/queries/project";
import { requireUser } from "@/lib/session";

export const metadata: Metadata = { title: "Accueil" };

const HOME_PROJECTS = 4;

const tileClassName = "flex min-w-0 items-center gap-3 rounded-xl border px-3.5 py-3 transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none";

function ReadingProgress({ status }: { status: SourceStatus }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">Lecture en cours</span>
        <span className="text-muted-foreground">{status.progressLabel}</span>
      </div>
      <Progress value={status.progress ?? 0} aria-label="Documents prêts" className="h-1.5 rounded-full" />
      {status.ready > 0 && (
        <span className="text-xs text-muted-foreground">Vous pouvez déjà poser des questions sur les documents prêts.</span>
      )}
    </div>
  );
}

export default async function Home() {
  const user = await requireUser();
  const [tree, projects, recent, stats, drive, providersModels, pipelineConfig] = await Promise.all([
    getSidebarTree(user.id),
    getProjects(user.id),
    getRecentConversations(user.id),
    getDocumentStats(user.id),
    getGoogleDriveConnection(user.id),
    getChatModelOptions(),
    getPipelineConfig(),
  ]);

  const status = sourceStatus(stats.counts);
  // No document at all: the page offers to add some first. With documents none of which is ready (being read,
  // to read again after a pipeline change, failed), the usual page says so and the question waits for them.
  const firstRun = status.total === 0;
  const noneReady = status.ready === 0;
  const firstName = user.name.trim().split(/\s+/)[0];

  // The pipeline generation model while the chat offers it, as a new conversation gets.
  const { generation } = pipelineConfig.parameters;
  const offered = providersModels.some((provider) =>
    provider.id === generation.providerId && provider.models.some((model) => model.name === generation.modelName));
  const fallback = providersModels[0];
  const initialModel = offered || !fallback
    ? generation
    : { providerId: fallback.id, modelName: fallback.models[0].name };

  return (
    // The children keep their place whatever the state: the import queue and the question typed survive the
    // refreshes while documents are read.
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-4 py-10 sm:px-8 sm:py-16">
      <ReadingRefresh reading={status.reading > 0} />

      <header className="flex flex-col items-center gap-2 text-center">
        {firstRun && <Bebert expression="waving" size={96} className="mb-2" />}
        <h1 className="font-heading text-3xl font-bold tracking-tight sm:text-4xl">
          {firstRun ? `Bienvenue, ${firstName}` : `Bonjour ${firstName}`}
        </h1>
        <p className="text-muted-foreground">
          {firstRun
            ? "Donnez vos documents à Bebert : il répondra à vos questions, en citant ses sources."
            : "Que voulez-vous savoir de vos documents ?"}
        </p>
      </header>

      <HomeImport cards={firstRun} driveConnected={!!drive} />

      <section aria-label="Poser une question" className="flex flex-col gap-3">
        <HomeQuestion
          providersModels={providersModels}
          initialModel={initialModel}
          projects={projects.map(({ id, name }) => ({ id, name }))}
          disabled={noneReady}
        />

        {!firstRun && (
          <div role="status" className="flex flex-col gap-3 rounded-xl border bg-muted/40 px-4 py-2.5 text-sm">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <span className="flex items-start gap-2.5">
                {noneReady
                  ? <Clock3 className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                  : <Check className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />}
                <span>
                <strong className="font-semibold">{status.headline}</strong>
                <span className="text-muted-foreground">
                  {" · "}Google Drive {drive ? "connecté" : "non connecté"}
                </span>
                </span>
              </span>
              <Link href="/knowledgebase" className="ml-auto font-medium underline-offset-4 hover:underline">
                {noneReady && status.reading === 0 ? "Voir la base de connaissance" : "Ajouter des documents"}
              </Link>
            </div>
            {noneReady && status.reading === 0 && (
              <span className="text-xs text-muted-foreground">
                Lancez la lecture de vos documents depuis la Base de connaissance pour pouvoir poser vos questions.
              </span>
            )}
            {status.reading > 0 && <ReadingProgress status={status} />}
          </div>
        )}
      </section>

      {!firstRun && (
        <div className="grid gap-6 sm:grid-cols-2">
          <section className="flex min-w-0 flex-col gap-2.5">
            <h2 className="flex min-h-6 items-center text-sm font-semibold text-muted-foreground">Reprendre une conversation</h2>
            {recent.length === 0 && <p className="text-sm text-muted-foreground">Aucune conversation pour l&apos;instant.</p>}
            {recent.map((conversation) => (
              <Link key={conversation.id} href={`/conversations/${conversation.id}`} className={`${tileClassName} flex-col items-stretch gap-0.5`}>
                <TruncatedText className="text-sm font-medium">{conversation.title ?? "Nouvelle conversation"}</TruncatedText>
                <TruncatedText className="text-xs text-muted-foreground">
                  {`${conversation.project?.name ?? "Bibliothèque"} · ${formatDistanceToNow(conversation.lastMessageAt, { addSuffix: true, locale: fr })}`}
                </TruncatedText>
              </Link>
            ))}
          </section>

          <section className="flex min-w-0 flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-muted-foreground">Mes projets</h2>
              <form action={createProject}>
                <Button variant="ghost" size="sm" className="text-xs">
                  <FolderPlus aria-hidden />
                  Nouveau projet
                </Button>
              </form>
            </div>
            {tree.projects.length === 0 && <p className="text-sm text-muted-foreground">Aucun projet pour l&apos;instant.</p>}
            {tree.projects.slice(0, HOME_PROJECTS).map((project) => (
              <Link key={project.id} href={`/projects/${project.id}`} className={tileClassName}>
                <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-signal/25 text-sm font-semibold">
                  {project.name.charAt(0).toUpperCase()}
                </span>
                <span className="flex min-w-0 flex-col gap-0.5">
                  <TruncatedText className="text-sm font-medium">{project.name}</TruncatedText>
                  <span className="text-xs text-muted-foreground">
                    {project._count.conversations} conversation{project._count.conversations > 1 ? "s" : ""}
                  </span>
                </span>
              </Link>
            ))}
          </section>
        </div>
      )}
    </div>
  );
}
