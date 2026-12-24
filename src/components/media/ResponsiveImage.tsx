import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { isMediaKey, media, type ResponsiveImageAsset } from '@/config/media';
import { cx } from '@/utils/cx';
import { ImagePlaceholder } from './ImagePlaceholder';
import styles from './media.module.css';

interface ResponsiveImageProps {
  /** Key into the media manifest. Unknown/missing keys render a labelled placeholder. */
  mediaKey: string | undefined;
  /** Use an asset directly instead of a manifest key (e.g. a photo slot). Takes precedence over `mediaKey`. */
  asset?: ResponsiveImageAsset;
  /** `sizes` attribute — describe the rendered width so the browser picks the right file. */
  sizes: string;
  className?: string;
  imgClassName?: string;
  priority?: boolean;
  /** Override alt (e.g. empty string when the image is purely decorative). */
  alt?: string;
  /** Fill the parent (object-fit: cover) instead of reserving intrinsic aspect ratio. */
  fill?: boolean;
  objectPosition?: string;
  placeholderLabel?: string;
  style?: CSSProperties;
}

/** Prefetch lazy images well before they enter view so fast desktop connections decode them before reveal. */
const PREFETCH_ROOT_MARGIN = '800px 0px 800px 0px';

export const srcSet = (a: ResponsiveImageAsset, ext: string) => a.widths.map((w) => `${a.base}-${w}.${ext} ${w}w`).join(', ');

/**
 * <picture> with AVIF → WebP → JPEG fallbacks, width-based srcset, early
 * viewport prefetching, decode-aware fade-in (instant on warm cache), and
 * reserved aspect ratio (zero layout shift). Falls back to a labelled
 * placeholder when the asset is missing or fails to load.
 */
export function ResponsiveImage({ mediaKey, asset: directAsset, sizes, className, imgClassName, priority, alt, fill, objectPosition, placeholderLabel, style }: ResponsiveImageProps) {
  const pictureRef = useRef<HTMLPictureElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const asset = directAsset ?? (isMediaKey(mediaKey) ? media[mediaKey] : undefined);
  const assetKey = asset ? `${asset.base}:${asset.widths.join(',')}` : '';

  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [instantKey, setInstantKey] = useState<string | null>(null);
  const [nearViewport, setNearViewport] = useState(Boolean(priority));

  const failed = failedKey === assetKey && assetKey !== '';
  const loaded = loadedKey === assetKey && assetKey !== '';
  const instant = instantKey === assetKey && assetKey !== '';

  // Start fetching below-the-fold images ahead of Chromium's tight fast-desktop lazy threshold.
  useEffect(() => {
    if (priority || nearViewport || !asset) return;
    const el = pictureRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      return;
    }
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          setNearViewport(true);
          io.disconnect();
        }
      },
      { rootMargin: PREFETCH_ROOT_MARGIN },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [priority, nearViewport, asset]);

  // Fast-path for warm cache / preloaded images: show immediately at opacity 1 with zero delay or flash.
  useLayoutEffect(() => {
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0 && assetKey) {
      setLoadedKey(assetKey);
      setInstantKey(assetKey);
    }
  }, [assetKey]);

  const decodeTimerRef = useRef<boolean>(true);
  useEffect(() => {
    decodeTimerRef.current = true;
    return () => {
      decodeTimerRef.current = false;
    };
  }, [assetKey]);

  const handleLoad = () => {
    if (!assetKey) return;
    const img = imgRef.current;
    // Wait for bitmap decode before revealing so large desktop AVIFs never flash blank mid-decode.
    if (!priority && img && typeof img.decode === 'function') {
      img
        .decode()
        .catch(() => {})
        .finally(() => {
          if (decodeTimerRef.current) setLoadedKey(assetKey);
        });
      return;
    }
    setLoadedKey(assetKey);
  };

  if (!asset || failed) {
    return <ImagePlaceholder className={className} label={placeholderLabel ?? 'Photograph'} fill={fill} style={style} />;
  }

  const largest = asset.widths[asset.widths.length - 1];
  const fallbackWidth = asset.widths.find((w) => w >= 960) ?? largest;
  const shouldLoadEager = Boolean(priority || nearViewport);

  return (
    <picture
      ref={pictureRef}
      className={cx(styles.picture, fill && styles.fill, className)}
      style={{ ...(!fill && { aspectRatio: String(asset.aspectRatio) }), ...style }}
    >
      {asset.formats.includes('avif') && <source type="image/avif" srcSet={srcSet(asset, 'avif')} sizes={sizes} />}
      {asset.formats.includes('webp') && <source type="image/webp" srcSet={srcSet(asset, 'webp')} sizes={sizes} />}
      <img
        ref={imgRef}
        className={cx(styles.img, imgClassName)}
        src={`${asset.base}-${fallbackWidth}.jpg`}
        srcSet={srcSet(asset, 'jpg')}
        sizes={sizes}
        alt={alt ?? asset.alt}
        width={largest}
        height={Math.round((largest ?? 0) / asset.aspectRatio)}
        loading={shouldLoadEager ? 'eager' : 'lazy'}
        decoding={priority ? 'sync' : 'async'}
        fetchPriority={priority ? 'high' : 'auto'}
        data-loaded={loaded ? 'true' : 'false'}
        data-instant={instant ? 'true' : undefined}
        onLoad={handleLoad}
        onError={() => setFailedKey(assetKey)}
        style={objectPosition ? { objectPosition } : undefined}
      />
    </picture>
  );
}
