import { useRef, useState, type ReactNode } from 'react';
import {
  PixelRatio,
  View,
  type GestureResponderEvent,
  type NativeTouchEvent,
} from 'react-native';

import { viewerStyles } from './viewerStyles';

type Size = { width: number; height: number };
type Point = { x: number; y: number };
type Transform = Point & { scale: number };
type Contact = Point & { span: number; time: number };

const fit: Transform = { x: 0, y: 0, scale: 1 };
const maxZoom = 8;

function contact(
  touches: readonly NativeTouchEvent[],
  viewport: Size,
): Contact | null {
  if (touches.length === 0 || touches.length > 2) return null;
  const [first, second = first] = touches;
  const dx = second.locationX - first.locationX;
  const dy = second.locationY - first.locationY;
  return {
    x: first.locationX + dx / 2 - viewport.width / 2,
    y: first.locationY + dy / 2 - viewport.height / 2,
    span: touches.length === 2 ? Math.max(1, Math.hypot(dx, dy)) : 0,
    time: first.timestamp,
  };
}

function transformImage(
  image: Size,
  viewport: Size,
  previous: Transform,
  from: Point,
  to: Point,
  zoom: number,
): Transform {
  const scale = Math.max(1, Math.min(zoom, maxZoom));
  if (scale === 1) return fit;

  // Preserve the image point under the fingers, stopping at the edges of the
  // contained picture (which may be much smaller than the view on one axis).
  const ratio = scale / previous.scale;
  const contain = Math.min(
    viewport.width / image.width,
    viewport.height / image.height,
  );
  function offset(axis: 'x' | 'y', dimension: keyof Size) {
    const limit = Math.max(
      0,
      (image[dimension] * contain * scale - viewport[dimension]) / 2,
    );
    const next = to[axis] - (from[axis] - previous[axis]) * ratio;
    return Math.min(limit, Math.max(-limit, next));
  }
  return { scale, x: offset('x', 'width'), y: offset('y', 'height') };
}

export function ZoomableView({
  children,
  image,
  title,
}: {
  children: ReactNode;
  image: Size | null;
  title: string;
}) {
  const [viewport, setViewport] = useState<Size>({ width: 0, height: 0 });
  const [transform, setTransform] = useState(fit);
  const previous = useRef<Contact | null>(null);
  const tapStart = useRef<Contact | null>(null);
  const lastTap = useRef<Contact | null>(null);

  function cancel() {
    previous.current = tapStart.current = lastTap.current = null;
  }

  function onTouchStart({ nativeEvent }: GestureResponderEvent) {
    const point = contact(nativeEvent.touches, viewport);
    previous.current = point;
    tapStart.current = point?.span === 0 ? point : null;
    if (!tapStart.current) lastTap.current = null;
  }

  function onTouchMove({ nativeEvent }: GestureResponderEvent) {
    const from = previous.current;
    const to = contact(nativeEvent.touches, viewport);
    previous.current = to;
    if (!image || !from || !to || Boolean(from.span) !== Boolean(to.span))
      return;
    const start = tapStart.current;
    if (start && Math.hypot(to.x - start.x, to.y - start.y) > 10) {
      tapStart.current = lastTap.current = null;
    }
    const factor = from.span ? to.span / from.span : 1;
    setTransform((current) =>
      transformImage(
        image,
        viewport,
        current,
        from,
        to,
        current.scale * factor,
      ),
    );
  }

  function onTouchEnd({ nativeEvent }: GestureResponderEvent) {
    // Rebase on the remaining finger so a pinch can flow straight into a drag.
    previous.current = contact(nativeEvent.touches, viewport);
    const start = tapStart.current;
    tapStart.current = null;
    if (
      !image ||
      !start ||
      nativeEvent.touches.length ||
      nativeEvent.timestamp - start.time > 250
    )
      return;
    const last = lastTap.current;
    if (
      last &&
      start.time - last.time <= 320 &&
      Math.hypot(start.x - last.x, start.y - last.y) < 32
    ) {
      lastTap.current = null;
      setTransform((current) =>
        transformImage(
          image,
          viewport,
          current,
          start,
          start,
          current.scale > 1 ? 1 : 3,
        ),
      );
    } else {
      lastTap.current = start;
    }
  }

  // Request extra pixels from expo-image for sharp zoom, while bounding the
  // decode size on high-density displays and very large photos.
  const longEdge = Math.max(viewport.width, viewport.height) * PixelRatio.get();
  const detail = Math.max(1, Math.min(3, 4096 / longEdge));

  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={title}
      accessibilityHint="Pinch or double-tap to zoom. Drag to move the picture."
      accessibilityActions={[
        { name: 'zoomIn', label: 'Zoom in' },
        { name: 'zoomOut', label: 'Zoom out' },
        { name: 'reset', label: 'Reset zoom' },
      ]}
      onAccessibilityAction={({ nativeEvent }) => {
        if (!image) return;
        const action = nativeEvent.actionName;
        setTransform((current) => {
          const zoom =
            action === 'zoomIn'
              ? current.scale * 2
              : action === 'zoomOut'
                ? current.scale / 2
                : 1;
          return transformImage(image, viewport, current, fit, fit, zoom);
        });
      }}
      onLayout={({ nativeEvent: { layout } }) => {
        if (
          layout.width !== viewport.width ||
          layout.height !== viewport.height
        ) {
          cancel();
          setTransform(fit);
          setViewport(layout);
        }
      }}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onTouchCancel={cancel}
      pointerEvents="box-only"
      style={viewerStyles.imageViewport}
    >
      {longEdge > 0 && (
        <View
          style={{
            width: viewport.width * detail,
            height: viewport.height * detail,
            transform: [
              { translateX: transform.x },
              { translateY: transform.y },
              { scale: transform.scale / detail },
            ],
          }}
        >
          {children}
        </View>
      )}
    </View>
  );
}
