// v2's count badge beat (WCPOS monorepo): `packages/components/src/badge/count-beat.tsx`. A count that goes up swells
// its badge, which springs back while the old number hands over to the new one; a count that goes down only hands over.
// v2 drives it with Reanimated; the app has none, so this is React Native's own Animated, on web and native alike.
import { useLayoutEffect, useRef, useState, type JSX } from 'react';
import { Animated, Easing, Platform } from 'react-native';
import { Text } from '@tallyui/components';
import { useReducedMotion } from './slide-over';

const SWELL = 1.3;
const SWELL_MS = 90;
// v2 components lib/motion.ts EASE_POINTS: the shared ease.
const EASE = Easing.bezier(0.2, 0.7, 0.2, 1);
const SETTLE = { stiffness: 380, damping: 11, mass: 0.6 };
/** How long the old number takes to hand over to the new one. */
const HANDOVER_MS = 170;
const useNativeDriver = Platform.OS !== 'web';

/** The last change drawn: `from` is the number that leaves, null when nothing moves. */
type Change = { value: number; text: string; identity: string | undefined; from: string | null; swell: boolean };

export function BeatingCount({ value, text, identity, className, textClassName, textTestID, testID }: {
  /** The count: which way it moved decides whether the badge swells. */
  value: number;
  /** What the badge reads. */
  text: string;
  /** What is being counted; another identity is not a change in the count. Undefined means no cart is settled yet:
   *  a change of the count under it moves nothing, and neither does going from it to an identity or back. */
  identity?: string;
  className?: string;
  textClassName?: string;
  textTestID?: string;
  testID?: string;
}): JSX.Element {
  const reduced = useReducedMotion();
  const [change, setChange] = useState<Change>({ value, text, identity, from: null, swell: false });
  const [finished, setFinished] = useState(change);
  // Adjusted during render, so the new number and the one it replaces are in the same first paint.
  if (change.value !== value || change.text !== text || change.identity !== identity) {
    const counted = !reduced && identity !== undefined && change.identity === identity && change.value !== value;
    setChange({ value, text, identity, from: counted ? change.text : null, swell: counted && value > change.value });
  }

  // `pop` is the badge's scale and `hand` how far the handover has got; both rest at 1.
  const pop = useRef(new Animated.Value(1)).current;
  const hand = useRef(new Animated.Value(1)).current;
  // A layout effect: `hand` is back at 0 before the browser paints, so the new number never shows in place first.
  useLayoutEffect(() => {
    if (change.from === null) {
      // Setting a value stops what was driving it: another cart's badge is at rest at once.
      pop.setValue(1);
      hand.setValue(1);
      return;
    }
    hand.setValue(0);
    Animated.timing(hand, { toValue: 1, duration: HANDOVER_MS, easing: Easing.linear, useNativeDriver })
      .start(result => { if (result.finished) setFinished(change); });
    // From wherever `pop` is, so a second add mid-beat does not jump. A removal leaves a beat under way to settle.
    if (change.swell) Animated.sequence([
      Animated.timing(pop, { toValue: SWELL, duration: SWELL_MS, easing: EASE, useNativeDriver }),
      Animated.spring(pop, { toValue: 1, ...SETTLE, useNativeDriver }),
    ]).start();
  }, [change, pop, hand]);
  useLayoutEffect(() => () => { pop.stopAnimation(); hand.stopAnimation(); }, [pop, hand]);

  // Sideways the swell counts for 0.55 of the upright one; the new number swells a further 1.2 of it inside the badge.
  const scaleX = pop.interpolate({ inputRange: [0, 1], outputRange: [0.45, 1] });
  const scale = pop.interpolate({ inputRange: [0, 1], outputRange: [-0.2, 1] });
  const leaving = hand.interpolate({ inputRange: [0, 0.45], outputRange: [1, 0], extrapolate: 'clamp' });
  const arriving = hand.interpolate({ inputRange: [0.3, 0.8], outputRange: [0, 1], extrapolate: 'clamp' });
  return (
    <Animated.View testID={testID} pointerEvents="none" className={className} style={{ transform: [{ scaleX }, { scaleY: pop }] }}>
      {change.from !== null && finished !== change ? (
        // Wider than the badge, so a leaving `New` does not wrap inside the narrower badge of a `1`.
        <Animated.View aria-hidden className="absolute -inset-x-6 inset-y-0 items-center justify-center" style={{ opacity: leaving }}>
          <Text className={textClassName}>{change.from}</Text>
        </Animated.View>
      ) : null}
      <Animated.View style={{ opacity: arriving, transform: [{ scale }] }}>
        <Text testID={textTestID} className={textClassName}>{text}</Text>
      </Animated.View>
    </Animated.View>
  );
}
