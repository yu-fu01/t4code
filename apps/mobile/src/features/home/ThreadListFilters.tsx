import { part, plural, useGT } from "gt-react-native";
import { Pressable, ScrollView } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Chip } from "../../components/ui/Chip";
import { ListFilterMenu } from "../layout/workspace/ListFilterMenu";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  HomeListFilterMenuEnvironment,
  HomeListFilterMenuProject,
} from "./home-list-filter-menu";

export function ThreadListFilters(props: {
  readonly environments: ReadonlyArray<HomeListFilterMenuEnvironment>;
  readonly projects: ReadonlyArray<HomeListFilterMenuProject>;
  readonly selectedEnvironmentIds: ReadonlyArray<EnvironmentId>;
  readonly selectedProjectKeys: ReadonlyArray<string>;
  readonly onEnvironmentToggle: (environmentId: EnvironmentId | null) => void;
  readonly onProjectToggle: (projectKey: string | null) => void;
  readonly onResetFilters?: () => void;
  readonly selectionActive?: boolean;
  readonly onToggleSelectionMode?: () => void;
  /** List padding the scroller bleeds through so pills start where row content does. */
  readonly gutter: number;
}) {
  const gt = useGT();
  const { themeAppearance } = useAppearancePreferences();
  const selectedEnvironmentSet = new Set(props.selectedEnvironmentIds);
  const selectedEnvironments = props.environments.filter((environment) =>
    selectedEnvironmentSet.has(environment.environmentId),
  );
  const selectedProjectSet = new Set(props.selectedProjectKeys);
  const selectedProjects = props.projects.filter((project) => selectedProjectSet.has(project.key));
  const environmentLabel =
    selectedEnvironments.length === 0
      ? gt`All environments`
      : selectedEnvironments.length === 1
        ? selectedEnvironments[0]!.label
        : gt`${plural(
            { count: selectedEnvironments.length },
            {
              one: part`${{ count: selectedEnvironments.length }} environment`,
              other: part`${{ count: selectedEnvironments.length }} environments`,
            },
          )}`;
  const projectLabel =
    selectedProjects.length === 0
      ? gt`All projects`
      : selectedProjects.length === 1
        ? selectedProjects[0]!.label
        : gt`${plural(
            { count: selectedProjects.length },
            {
              one: part`${{ count: selectedProjects.length }} project`,
              other: part`${{ count: selectedProjects.length }} projects`,
            },
          )}`;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={{ marginHorizontal: -props.gutter, overflow: "visible" }}
      contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 2, paddingBottom: 10, gap: 8 }}
    >
      <ListFilterMenu
        label={environmentLabel}
        selectionIcon={
          selectedEnvironments.length === 1 ? selectedEnvironments[0]!.icon : undefined
        }
        accessibilityLabel={gt`Filter threads by environment`}
        active={selectedEnvironments.length > 0}
        actions={[
          {
            id: "all",
            title: gt`All environments`,
            state: selectedEnvironments.length === 0 ? "on" : "off",
          },
          ...props.environments.map((environment) => {
            const checked = selectedEnvironmentSet.has(environment.environmentId);
            const keepsMenuPresented =
              selectedEnvironments.length > 0 && !(selectedEnvironments.length === 1 && checked);
            return {
              id: JSON.stringify(environment.environmentId),
              title: environment.label,
              image: environment.icon,
              state: checked ? ("on" as const) : ("off" as const),
              ...(keepsMenuPresented ? { attributes: { keepsMenuPresented: true } } : {}),
            };
          }),
        ]}
        onSelect={(id) => {
          if (id === "all") props.onEnvironmentToggle(null);
          else {
            const environment = props.environments.find(
              (candidate) => JSON.stringify(candidate.environmentId) === id,
            );
            if (environment) props.onEnvironmentToggle(environment.environmentId);
          }
        }}
      />
      <ListFilterMenu
        label={projectLabel}
        accessibilityLabel={gt`Filter threads by project`}
        active={selectedProjects.length > 0}
        actions={[
          {
            id: "all",
            title: gt`All projects`,
            state: selectedProjects.length === 0 ? "on" : "off",
          },
          ...props.projects.map((project) => {
            const checked = selectedProjectSet.has(project.key);
            const keepsMenuPresented =
              selectedProjects.length > 0 && !(selectedProjects.length === 1 && checked);
            return {
              id: JSON.stringify(project.key),
              title: project.label,
              state: checked ? ("on" as const) : ("off" as const),
              ...(keepsMenuPresented ? { attributes: { keepsMenuPresented: true } } : {}),
            };
          }),
        ]}
        onSelect={(id) => {
          if (id === "all") props.onProjectToggle(null);
          else {
            const project = props.projects.find(
              (candidate) => JSON.stringify(candidate.key) === id,
            );
            if (project) props.onProjectToggle(project.key);
          }
        }}
      />
      {selectedEnvironments.length > 0 || selectedProjects.length > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Reset thread filters`}
          className="h-8 w-8 items-center justify-center"
          onPress={() => {
            if (props.onResetFilters) {
              props.onResetFilters();
            } else {
              props.onEnvironmentToggle(null);
              props.onProjectToggle(null);
            }
          }}
        >
          <SymbolView name="xmark.circle.fill" size={18} tintColorClassName="accent-icon-muted" />
        </Pressable>
      ) : null}
      {props.onToggleSelectionMode ? (
        <Chip
          label={gt({ context: "verb, enters multi-select mode for threads" })`Select`}
          accessibilityLabel={props.selectionActive ? gt`Cancel selection` : gt`Select threads`}
          icon="checkmark.circle"
          selected={props.selectionActive}
          glass
          colorScheme={themeAppearance}
          onPress={props.onToggleSelectionMode}
        />
      ) : null}
    </ScrollView>
  );
}
