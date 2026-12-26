// v2 components/error-boundary/fallback.tsx (wide form) and navigation-area/area-page.tsx:53-57: a page that throws shows
// a bar in place of its body, and the area's navigation stays usable. The words are English constants, as v2's are.
import { Component, type JSX, type ReactNode } from 'react';
import { View } from 'react-native';
import { Path } from 'react-native-svg';
import type { ErrorBoundaryProps } from 'expo-router';
import { createSvgIcon, IconButton, Text, XIcon } from '@tallyui/components';

// tabler `alert-triangle`.
const WarningGlyph = createSvgIcon('InlineErrorGlyph', () => <Path d="M12 9v4m-1.637-9.409L2.257 17.125a1.914 1.914 0 0 0 1.636 2.871h16.214a1.914 1.914 0 0 0 1.636-2.87L13.637 3.59a1.914 1.914 0 0 0-3.274 0zM12 16h.01" />);

export function ErrorBar({ error, onDismiss }: { error: unknown; onDismiss: () => void }): JSX.Element {
  const message = error instanceof Error ? error.message : String(error);
  return (
    <View testID="error-boundary-fallback" className="w-full flex-row items-start gap-2 rounded-md bg-destructive p-2">
      <WarningGlyph size={20} className="text-destructive-foreground" />
      <View className="flex-1">
        <Text testID="error-boundary-fallback-title" className="font-bold text-destructive-foreground">Something went wrong:</Text>
        <Text testID="error-boundary-fallback-message" selectable className="text-destructive-foreground">{message}</Text>
      </View>
      <IconButton variant="ghost" testID="error-boundary-fallback-dismiss" accessibilityLabel="Dismiss" onPress={onDismiss}><XIcon size={16} className="text-destructive-foreground" /></IconButton>
    </View>
  );
}

// v2 area-page.tsx:53-57 puts the boundary inside each page; as an expo-router route `ErrorBoundary` it mounts below the area's navigator, so the Slot stays mounted (React #185, settings-area.tsx:90).
export function AreaErrorBar({ error, retry }: ErrorBoundaryProps): JSX.Element {
  return <ErrorBar error={error} onDismiss={() => { void retry(); }} />;
}

type ListErrorState = { caught: { error: unknown } | null };

// Calls a function child below the boundary, which cannot catch its own render; module-level, so a new function keeps the state inside.
function Drawn({ draw }: { draw(): ReactNode }): JSX.Element { return <>{draw()}</>; }

export class ListErrorBoundary extends Component<{ resetKey?: string; onDismiss?: () => void; children: ReactNode | (() => ReactNode) }, ListErrorState> {
  state: ListErrorState = { caught: null };
  static getDerivedStateFromError(error: unknown) { return { caught: { error } }; }
  dismiss = () => { this.setState({ caught: null }); this.props.onDismiss?.(); };
  componentDidUpdate(prevProps: this['props'], prevState: ListErrorState) {
    if (prevState.caught && prevProps.resetKey !== this.props.resetKey) this.setState({ caught: null });
  }
  render() {
    const { children } = this.props;
    return this.state.caught
      ? <ErrorBar error={this.state.caught.error} onDismiss={this.dismiss} />
      : typeof children === 'function' ? <Drawn draw={children} /> : children;
  }
}
