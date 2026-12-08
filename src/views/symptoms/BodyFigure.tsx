import { Platform, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Rect, Text as SvgText } from 'react-native-svg';

import { BODY_AREA_LABELS, type BodyArea } from '../../models/Symptom';
import { useThemeColors } from '../../theme';

export type BodySide = 'front' | 'back';

type Shape = { area: BodyArea; x: number; y: number; width: number; height: number; round?: boolean };

// A simple figure drawn from boxes and one circle, in a 200 x 360 space.
// Seen from the front, the person's right side is on the viewer's left; from the back it is the other way round.
function shapes(side: BodySide): Shape[] {
  const viewerLeft = side === 'front' ? 'right' : 'left';
  const viewerRight = side === 'front' ? 'left' : 'right';
  return [
    { area: 'head', x: 74, y: 6, width: 52, height: 52, round: true },
    { area: 'neck', x: 86, y: 60, width: 28, height: 16 },
    { area: side === 'front' ? 'chest' : 'upper-back', x: 62, y: 78, width: 76, height: 62 },
    { area: side === 'front' ? 'abdomen' : 'lower-back', x: 64, y: 142, width: 72, height: 58 },
    { area: `${viewerLeft}-arm`, x: 30, y: 80, width: 30, height: 122 },
    { area: `${viewerRight}-arm`, x: 140, y: 80, width: 30, height: 122 },
    { area: `${viewerLeft}-leg`, x: 64, y: 202, width: 34, height: 150 },
    { area: `${viewerRight}-leg`, x: 102, y: 202, width: 34, height: 150 },
  ];
}

type BodyFigureProps = {
  side: BodySide;
  counts: Record<BodyArea, number>;
  onPress: (area: BodyArea) => void;
};

// On web, react-native-svg turns a shape's onPress into native touch handlers that the browser rejects
// with console warnings. A plain click handler does the same job there; onPress must then be null,
// otherwise the library overwrites onClick.
function pressProps(onPress: () => void): { onPress?: () => void } {
  return Platform.OS === 'web' ? ({ onPress: null, onClick: onPress } as object) : { onPress };
}

// The body shaded by how many entries each area has. Darker means more entries, never "worse".
// The page also lists the areas as buttons, for screen readers and small fingers.
export default function BodyFigure({ side, counts, onPress }: BodyFigureProps) {
  const colors = useThemeColors();
  const visible = shapes(side);
  const most = Math.max(1, ...visible.map((s) => counts[s.area]));

  return (
    <View style={styles.box}>
      <Svg width={220} height={396} viewBox="0 0 200 360">
        {visible.map((s) => {
          const count = counts[s.area];
          const shade = {
            fill: count > 0 ? colors.primary : colors.surface,
            fillOpacity: count > 0 ? 0.2 + (0.75 * count) / most : 1,
            stroke: colors.primary,
            strokeWidth: 1.5,
            ...pressProps(() => onPress(s.area)),
          };
          return s.round ? (
            <Circle key={s.area} cx={s.x + s.width / 2} cy={s.y + s.height / 2} r={s.width / 2} {...shade} />
          ) : (
            <Rect key={s.area} x={s.x} y={s.y} width={s.width} height={s.height} rx={10} {...shade} />
          );
        })}
        {visible.map((s) =>
          counts[s.area] > 0 ? (
            <SvgText
              key={`${s.area}-count`}
              x={s.x + s.width / 2}
              y={s.y + s.height / 2 + 5}
              fontSize={14}
              fontWeight="700"
              fill={counts[s.area] / most > 0.5 ? colors.onPrimary : colors.text}
              textAnchor="middle">
              {String(counts[s.area])}
            </SvgText>
          ) : null,
        )}
      </Svg>
      <Text style={[styles.hint, { color: colors.textMuted }]} accessibilityLabel={`${side} view. Areas: ${visible.map((s) => BODY_AREA_LABELS[s.area]).join(', ')}`}>
        {side === 'front' ? 'Front view: their right is on your left.' : 'Back view: their left is on your left.'}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { alignItems: 'center', gap: 8, paddingVertical: 12 },
  hint: { fontSize: 13, textAlign: 'center' },
});
