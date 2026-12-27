import type { JSX, ReactNode } from 'react';
import { ScrollView, View } from 'react-native';
import { Path } from 'react-native-svg';
import { Button, Card, createSvgIcon, Text } from '@tallyui/components';
import { useIsWide } from '../lib/layout/wide';
import { errorCodeDocUrl } from '../lib/logs/error-code-docs';
import { DocsLink } from './docs-link';

// v2 tone-disc warning glyph (tabler `warning`).
const WarningGlyph = createSvgIcon('WarningGlyph', () => <Path d="M12 9v4m-1.637-9.409L2.257 17.125a1.914 1.914 0 0 0 1.636 2.871h16.214a1.914 1.914 0 0 0 1.636-2.87L13.637 3.59a1.914 1.914 0 0 0-3.274 0M12 16h.01" />);

export function GateScreen({ testID, title, description, children, onLogout, code }: {
  testID: string; title: string; description: string; children: ReactNode; onLogout(): void; code?: string;
}): JSX.Element {
  const wide = useIsWide();
  return (
    <ScrollView className="flex-1 bg-background" contentContainerClassName="grow items-center justify-center p-4">
      <Card testID={`${testID}-screen`} className={`w-full max-w-md items-center gap-4 ${wide ? 'p-8' : 'p-4'}`}>
        <View className="size-14 items-center justify-center rounded-full bg-warning-bg">
          <WarningGlyph size={28} strokeWidth={1.5} className="text-warning-text" />
        </View>
        <Text role="heading" testID={`${testID}-title`} className="text-center text-xl font-semibold text-foreground">{title}</Text>
        <Text testID={`${testID}-description`} className="text-center text-muted-foreground">{description}</Text>
        <View className="w-full gap-2">
          {children}
          <Button variant="outline" testID={`${testID}-logout`} className="w-full" onPress={onLogout}><Text>Log out</Text></Button>
        </View>
        {code && <DocsLink testID={`${testID}-docs-link-${code}`} href={errorCodeDocUrl(code)} code={code} className="self-center">Learn more</DocsLink>}
      </Card>
    </ScrollView>
  );
}
