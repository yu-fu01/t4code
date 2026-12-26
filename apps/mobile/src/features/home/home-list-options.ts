import { toggleFilterSelection } from "@t3tools/client-runtime/state/home-project-scopes";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type SidebarProjectGroupingMode,
  DEFAULT_SIDEBAR_PROJECT_SORT_ORDER,
} from "@t3tools/contracts/settings";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { createContext, createElement, useContext, useState, type PropsWithChildren } from "react";

import type { ThreadListFilters } from "../../persistence/mobile-preferences";
import { saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import type { HomeProjectSortOrder } from "./homeThreadList";

export interface HomeListOptions {
  readonly selectedEnvironmentIds: ReadonlyArray<EnvironmentId>;
  readonly selectedProjectKeys: ReadonlyArray<string>;
  readonly projectSortOrder: HomeProjectSortOrder;
}

export interface ResolvedHomeListOptions extends HomeListOptions {
  readonly projectGroupingMode: SidebarProjectGroupingMode;
}

function sameStringArray(left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function defaultHomeListOptions(filters?: ThreadListFilters): HomeListOptions {
  return {
    selectedEnvironmentIds: filters?.environmentIds ?? [],
    selectedProjectKeys: filters?.projectKeys ?? [],
    projectSortOrder:
      DEFAULT_SIDEBAR_PROJECT_SORT_ORDER === "manual"
        ? "updated_at"
        : DEFAULT_SIDEBAR_PROJECT_SORT_ORDER,
  };
}

type HomeListOptionsUpdate =
  | Partial<HomeListOptions>
  | ((current: HomeListOptions) => Partial<HomeListOptions>);

interface HomeListOptionsContextValue {
  readonly options: HomeListOptions;
  readonly updateOptions: (update: HomeListOptionsUpdate) => void;
  readonly projectGroupingMode: SidebarProjectGroupingMode;
}

const HomeListOptionsContext = createContext<HomeListOptionsContextValue | null>(null);

export function HomeListOptionsProvider({
  children,
  projectGroupingMode,
  savedFilters,
}: PropsWithChildren<{
  readonly projectGroupingMode: SidebarProjectGroupingMode;
  readonly savedFilters?: ThreadListFilters | undefined;
}>) {
  const registry = useContext(RegistryContext);
  const [optionsAtom] = useState(() => Atom.make(defaultHomeListOptions(savedFilters)));
  const options = useAtomValue(optionsAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  // Only the scope persists; the sort order is per session. Updates read the
  // registry, so several in one event each build on the last and save it.
  const updateOptions = (update: HomeListOptionsUpdate) => {
    const current = registry.get(optionsAtom);
    const patch = typeof update === "function" ? update(current) : update;
    const next = { ...current, ...patch };
    registry.set(optionsAtom, next);
    if (
      !sameStringArray(next.selectedEnvironmentIds, current.selectedEnvironmentIds) ||
      !sameStringArray(next.selectedProjectKeys, current.selectedProjectKeys)
    ) {
      void savePreferences({
        threadListFilters: {
          environmentIds: next.selectedEnvironmentIds,
          projectKeys: next.selectedProjectKeys,
        },
      });
    }
  };
  const value = { options, updateOptions, projectGroupingMode };
  return createElement(HomeListOptionsContext, { value }, children);
}

export function useHomeListOptions(availableEnvironmentIds: ReadonlySet<EnvironmentId>) {
  const shared = useContext(HomeListOptionsContext);
  const [localOptions, setLocalOptions] = useState<HomeListOptions>(defaultHomeListOptions);
  const options = shared?.options ?? localOptions;
  const updateOptions =
    shared?.updateOptions ??
    ((update: HomeListOptionsUpdate) =>
      setLocalOptions((current) => ({
        ...current,
        ...(typeof update === "function" ? update(current) : update),
      })));
  const selectedEnvironmentIds = options.selectedEnvironmentIds.filter((id) =>
    availableEnvironmentIds.has(id),
  );
  const availableOptions = sameStringArray(selectedEnvironmentIds, options.selectedEnvironmentIds)
    ? options
    : { ...options, selectedEnvironmentIds };
  const resolvedOptions: ResolvedHomeListOptions = {
    ...availableOptions,
    projectGroupingMode: shared?.projectGroupingMode ?? "repository",
  };

  const toggleSelectedEnvironmentId = (value: EnvironmentId | null) => {
    updateOptions((current) => ({
      selectedEnvironmentIds: toggleFilterSelection(
        current.selectedEnvironmentIds.filter((id) => availableEnvironmentIds.has(id)),
        value,
      ),
    }));
  };
  const toggleSelectedProjectKey = (
    value: string | null,
    resolveCurrentKeys?: (keys: ReadonlyArray<string>) => ReadonlyArray<string>,
  ) => {
    updateOptions((current) => {
      const resolved = resolveCurrentKeys
        ? resolveCurrentKeys(current.selectedProjectKeys)
        : current.selectedProjectKeys;
      return { selectedProjectKeys: toggleFilterSelection(resolved, value) };
    });
  };
  const resetFilters = () => {
    updateOptions({ selectedEnvironmentIds: [], selectedProjectKeys: [] });
  };
  const setProjectSortOrder = (value: HomeProjectSortOrder) => {
    updateOptions({ projectSortOrder: value });
  };
  return {
    options: resolvedOptions,
    toggleSelectedEnvironmentId,
    toggleSelectedProjectKey,
    resetFilters,
    setProjectSortOrder,
  } as const;
}
