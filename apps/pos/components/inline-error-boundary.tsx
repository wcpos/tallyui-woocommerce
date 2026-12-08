// v2 components/error-boundary/fallback.tsx (wide form) and navigation-area/area-page.tsx:53-57: a page that throws shows
// a bar in place of its body, and the area's navigation stays usable. The words are English constants, as v2's are.
import { Component, type JSX, type ReactNode } from 'react';
import { View } from 'react-native';
import { Path } from 'react-native-svg';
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

interface InlineErrorBoundaryProps { children: ReactNode; resetKey?: string }
interface InlineErrorBoundaryState { error?: unknown; caught: boolean }

// `caught` is kept apart from `error` so a thrown `undefined` still shows the bar.
export class InlineErrorBoundary extends Component<InlineErrorBoundaryProps, InlineErrorBoundaryState> {
  state: InlineErrorBoundaryState = { error: undefined, caught: false };

  static getDerivedStateFromError(error: unknown): InlineErrorBoundaryState {
    return { error, caught: true };
  }

  // v2 mounts one boundary per page; this one sits above the area's Slot, so moving to another page clears it.
  componentDidUpdate(prev: InlineErrorBoundaryProps): void {
    if (prev.resetKey !== this.props.resetKey && this.state.caught) this.dismiss();
  }

  // v2 resetErrorBoundary: the children mount again.
  dismiss = (): void => { this.setState({ error: undefined, caught: false }); };

  render(): ReactNode {
    return this.state.caught ? <ErrorBar error={this.state.error} onDismiss={this.dismiss} /> : this.props.children;
  }
}
