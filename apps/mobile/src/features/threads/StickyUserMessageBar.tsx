import {
  formatStickyUserMessagePreview,
  type StickyUserMessageInput,
} from "@t3tools/client-runtime/sticky-user-message";
import { textDirection } from "@t3tools/shared/textDirection";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import Animated, { FadeIn, FadeOut, ReduceMotion } from "react-native-reanimated";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { GlassSurface } from "../../components/ui/GlassSurface";

interface StickyUserMessageBarProps {
  readonly messageKey: string;
  readonly message: StickyUserMessageInput;
  readonly onJump: () => void;
}

const ENTERING = FadeIn.duration(140).reduceMotion(ReduceMotion.System);
const EXITING = FadeOut.duration(120).reduceMotion(ReduceMotion.System);

export function StickyUserMessageBar({ messageKey, message, onJump }: StickyUserMessageBarProps) {
  const gt = useGT();
  const messages = useMessages();
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [truncatedKey, setTruncatedKey] = useState<string | null>(null);

  const preview = formatStickyUserMessagePreview(message, messages);
  if (preview === null) {
    return null;
  }

  const expanded = expandedKey === messageKey;
  const hasMultiline = preview.fullText.includes("\n");
  const canExpand = expanded || hasMultiline || truncatedKey === messageKey;
  const isRtl = textDirection(preview.previewText) === "rtl";
  const textAlign = isRtl ? "right" : "left";

  const toggleExpanded = () => {
    setExpandedKey((current) => (current === messageKey ? null : messageKey));
  };

  const jumpLabel = gt`Jump to message`;
  const expandLabel = expanded ? gt`Collapse message` : gt`Expand message`;

  return (
    <Animated.View entering={ENTERING} exiting={EXITING}>
      <GlassSurface className="px-3 py-2" style={{ borderRadius: 16 }}>
        <View className="flex-row items-start gap-2">
          <View className="mt-1 h-3.5 w-0.5 shrink-0 rounded-full bg-icon-subtle opacity-60" />

          {expanded ? (
            <ScrollView
              className="max-h-40 min-w-0 flex-1"
              nestedScrollEnabled
              showsVerticalScrollIndicator
            >
              <AppText
                selectable
                textRole="footnote"
                className="text-foreground"
                style={{ textAlign, writingDirection: isRtl ? "rtl" : "ltr" }}
              >
                {preview.guestName ? (
                  <AppText textRole="footnote" className="font-t3-medium text-foreground-muted">
                    {`${preview.guestName}: `}
                  </AppText>
                ) : null}
                {preview.fullText}
              </AppText>
            </ScrollView>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Jump to message: ${{ text: preview.previewText }}`}
              onPress={onJump}
              className="min-w-0 flex-1"
            >
              <AppText
                numberOfLines={2}
                ellipsizeMode="tail"
                onTextLayout={(event) => {
                  const overflows = event.nativeEvent.lines.length > 2;
                  if (overflows && truncatedKey !== messageKey) {
                    setTruncatedKey(messageKey);
                  }
                }}
                textRole="footnote"
                className="text-foreground"
                style={{ textAlign, writingDirection: isRtl ? "rtl" : "ltr" }}
              >
                {preview.guestName ? (
                  <AppText textRole="footnote" className="font-t3-medium text-foreground-muted">
                    {`${preview.guestName}: `}
                  </AppText>
                ) : null}
                {preview.previewText}
              </AppText>
            </Pressable>
          )}

          <View className="flex-row items-center gap-1 pt-0.5">
            {canExpand ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={expandLabel}
                accessibilityState={{ expanded }}
                hitSlop={8}
                onPress={toggleExpanded}
                className="h-6 w-6 items-center justify-center rounded-full"
              >
                <SymbolView
                  name={expanded ? "chevron.up" : "chevron.down"}
                  size={13}
                  tintColorClassName="accent-icon-subtle"
                />
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={jumpLabel}
              hitSlop={8}
              onPress={onJump}
              className="h-6 w-6 items-center justify-center rounded-full"
            >
              <SymbolView name="arrow.up" size={13} tintColorClassName="accent-icon-subtle" />
            </Pressable>
          </View>
        </View>
      </GlassSurface>
    </Animated.View>
  );
}
