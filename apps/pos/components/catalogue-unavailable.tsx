// The till's centred notice while the catalogue is connecting (with v2's progress bar) or failed to start; Try again starts it anew where that is safe,
// and Sign out gives a refused user a way out.
import { View } from 'react-native';
import { Button, Progress, Text } from '@tallyui/components';
import { useCatalogue } from '../lib/catalogue/catalogue-context';

export function CatalogueUnavailable({ message, onSignOut }: { message: string; onSignOut?: () => void }) {
  const { status, progress, retry } = useCatalogue();
  return (
    <View className="flex-1 items-center justify-center gap-4 bg-background p-6">
      {status === 'starting' && typeof progress === 'number' ? (
        <View className="w-48">
          <Progress testID="catalogue-progress" value={progress} className="h-2 bg-muted" accessibilityLabel={message} />
        </View>
      ) : null}
      <Text className="text-center text-foreground">{message}</Text>
      {status === 'error' && retry ? <Button testID="catalogue-error-retry" onPress={retry}><Text>Try again</Text></Button> : null}
      {onSignOut ? <Button variant="outline" testID="catalogue-error-sign-out" onPress={onSignOut}><Text>Sign out</Text></Button> : null}
    </View>
  );
}
