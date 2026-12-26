import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import {
  buildHomeProjectScopes,
  resolveHomeProjectFilterScopes,
  toggleFilterSelection,
} from "./homeThreadList";
import { buildBoringProjectFolderScopes } from "@t3tools/client-runtime/state/home-project-scopes";
import { makeThreadShellFixture } from "../../test-fixtures";
import { buildThreadListItems } from "@t3tools/client-runtime/state/thread-list";

function makeProject(
  input: Partial<EnvironmentProject> & Pick<EnvironmentProject, "environmentId" | "id" | "title">,
): EnvironmentProject {
  return {
    workspaceRoot: `/workspaces/${input.id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    ...input,
  };
}

function makeThread(
  input: Partial<EnvironmentThreadShell> &
    Pick<EnvironmentThreadShell, "environmentId" | "id" | "projectId" | "title">,
): EnvironmentThreadShell {
  return makeThreadShellFixture({
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    archivedAt: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    ...input,
  });
}

describe("home project scopes", () => {
  it("filters threads across both scratch hosts while retaining the selected environment boundary", () => {
    const localEnvironmentId = EnvironmentId.make("local");
    const remoteEnvironmentId = EnvironmentId.make("remote");
    const projects = [
      makeProject({
        environmentId: localEnvironmentId,
        id: ProjectId.make("scratch-local"),
        title: "No project",
        workspaceRoot: "/local/scratch",
        isScratch: true,
      }),
      makeProject({
        environmentId: remoteEnvironmentId,
        id: ProjectId.make("scratch-remote"),
        title: "No project",
        workspaceRoot: "/remote/scratch",
        isScratch: true,
      }),
      makeProject({
        environmentId: remoteEnvironmentId,
        id: ProjectId.make("ordinary"),
        title: "No project",
      }),
    ];
    const threads = projects.map((project) =>
      makeThread({
        environmentId: project.environmentId,
        projectId: project.id,
        id: ThreadId.make(`thread-${project.id}`),
        title: project.id,
      }),
    );
    const scopes = buildHomeProjectScopes({
      projects,
      environmentId: null,
      projectGroupingMode: "separate",
    });
    expect(scopes).toHaveLength(2);
    const scratchScope = scopes.find((scope) => scope.representative.isScratch)!;
    const filtered = buildThreadListItems({
      threads,
      environmentId: null,
      projectRefs: scratchScope.projectRefs,
      searchQuery: "",
      now: "2026-06-01T00:00:00.000Z",
    });
    expect(filtered.items.map((item) => item.thread.id).sort()).toEqual(
      threads
        .slice(0, 2)
        .map((thread) => thread.id)
        .sort(),
    );
    const remoteScopes = buildHomeProjectScopes({
      projects,
      environmentId: remoteEnvironmentId,
      projectGroupingMode: "separate",
    });
    const remoteScratch = remoteScopes.find((scope) => scope.representative.isScratch)!;
    expect(remoteScratch.key).toBe(scratchScope.key);
    expect(remoteScratch.projectRefs).toEqual([
      { environmentId: remoteEnvironmentId, projectId: projects[1]!.id },
    ]);
    expect(
      buildThreadListItems({
        threads,
        environmentId: remoteEnvironmentId,
        projectRefs: remoteScratch.projectRefs,
        searchQuery: "",
        now: "2026-06-01T00:00:00.000Z",
      }).items.map((item) => item.thread.id),
    ).toEqual([threads[1]!.id]);
  });

  it("does not merge unrelated repositories that share a title", () => {
    const environmentId = EnvironmentId.make("environment-1");
    const projects = ["one", "two"].map((name) =>
      makeProject({
        environmentId,
        id: ProjectId.make(`project-${name}`),
        title: "app",
        repositoryIdentity: {
          canonicalKey: `github.com/example/${name}`,
          locator: {
            source: "git-remote" as const,
            remoteName: "origin",
            remoteUrl: `git@github.com:example/${name}.git`,
          },
        },
      }),
    );

    expect(
      buildHomeProjectScopes({
        projects,
        environmentId: null,
        projectGroupingMode: "repository",
      }),
    ).toHaveLength(2);
  });

  it("supports multi-select environments and projects with toggle semantics", () => {
    const envA = EnvironmentId.make("env-a");
    const envB = EnvironmentId.make("env-b");
    const envC = EnvironmentId.make("env-c");
    expect(toggleFilterSelection([], envA)).toEqual([envA]);
    expect(toggleFilterSelection([envA], envB)).toEqual([envA, envB]);
    expect(toggleFilterSelection([envA, envB], envA)).toEqual([envB]);
    expect(toggleFilterSelection([envB], envB)).toEqual([]);
    expect(toggleFilterSelection([envA, envB], null)).toEqual([]);

    const projects = [
      makeProject({ environmentId: envA, id: ProjectId.make("proj-a1"), title: "Alpha" }),
      makeProject({ environmentId: envA, id: ProjectId.make("proj-a2"), title: "Beta" }),
      makeProject({ environmentId: envB, id: ProjectId.make("proj-b1"), title: "Gamma" }),
      makeProject({ environmentId: envC, id: ProjectId.make("proj-c1"), title: "Delta" }),
    ];
    const threads = projects.map((project) =>
      makeThread({
        environmentId: project.environmentId,
        projectId: project.id,
        id: ThreadId.make(`thread-${project.id}`),
        title: project.title,
      }),
    );

    // Selecting two environments includes projects and threads from both, excluding the third.
    const scopes = buildHomeProjectScopes({
      projects,
      environmentIds: [envA, envB],
      projectGroupingMode: "separate",
    });
    expect(scopes.map((scope) => scope.title).sort()).toEqual(["Alpha", "Beta", "Gamma"]);

    const envFiltered = buildThreadListItems({
      threads,
      environmentIds: [envA, envB],
      projectRefs: null,
      searchQuery: "",
      now: "2026-06-01T00:00:00.000Z",
    });
    expect(envFiltered.items.map((item) => item.thread.id).sort()).toEqual([
      "thread-proj-a1",
      "thread-proj-a2",
      "thread-proj-b1",
    ]);

    // Selecting two projects simultaneously filters threads to the union of both projects.
    const alphaScope = scopes.find((scope) => scope.title === "Alpha")!;
    const gammaScope = scopes.find((scope) => scope.title === "Gamma")!;
    const selectedScopes = resolveHomeProjectFilterScopes(scopes, projects, {
      selectedProjectKeys: [alphaScope.key, gammaScope.key, "missing-key"],
      projectGroupingMode: "separate",
    });
    expect(selectedScopes.map((scope) => scope.key)).toEqual([alphaScope.key, gammaScope.key]);

    const projectFiltered = buildThreadListItems({
      threads,
      environmentIds: [envA, envB],
      projectRefs: selectedScopes.flatMap((scope) => scope.projectRefs),
      searchQuery: "",
      now: "2026-06-01T00:00:00.000Z",
    });
    expect(projectFiltered.items.map((item) => item.thread.id).sort()).toEqual([
      "thread-proj-a1",
      "thread-proj-b1",
    ]);

    expect(
      buildBoringProjectFolderScopes({
        projectScopes: scopes,
        threads,
        filterScopes: selectedScopes,
      })
        .map((scope) => scope.title)
        .sort(),
    ).toEqual(["Alpha", "Gamma"]);
  });
});
