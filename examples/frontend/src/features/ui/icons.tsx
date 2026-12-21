import { useState, type ComponentType } from "react";
import {
  AlertCircle,
  Bell,
  Calendar,
  Car,
  Check,
  ChartColumn,
  Clock,
  CreditCard,
  Dumbbell,
  FileText,
  Globe,
  Heart,
  Home,
  Info,
  Link2,
  Mail,
  MapPin,
  Music,
  Package,
  Plane,
  Play,
  ShoppingBag,
  Sparkles,
  Star,
  Sun,
  User,
  Video,
  Wallet,
} from "lucide-react";
import { safeUrl } from "@/features/ui/spec";

const ICONS: Record<string, ComponentType<{ size?: number; className?: string }>> = {
  alert: AlertCircle,
  bell: Bell,
  calendar: Calendar,
  car: Car,
  check: Check,
  chart: ChartColumn,
  clock: Clock,
  card: CreditCard,
  fitness: Dumbbell,
  file: FileText,
  globe: Globe,
  heart: Heart,
  home: Home,
  info: Info,
  link: Link2,
  mail: Mail,
  pin: MapPin,
  music: Music,
  package: Package,
  plane: Plane,
  play: Play,
  shopping: ShoppingBag,
  sparkles: Sparkles,
  star: Star,
  sun: Sun,
  user: User,
  video: Video,
  wallet: Wallet,
};
export const ICON_NAMES = Object.keys(ICONS);

/** Where site icons come from. Swap it for your own proxy (`{domain}` is replaced) if you don't want sites looked up through a third party. */
const FAVICON_URL: string =
  import.meta.env.VITE_FAVICON_URL ?? "https://www.google.com/s2/favicons?domain={domain}&sz=128";
const faviconUrl = (domain: string) => FAVICON_URL.replace("{domain}", encodeURIComponent(domain));

/** A site's own icon, falling back to its first letter when it can't be loaded (offline, unknown site). */
export function SiteIcon({
  domain,
  size = 18,
  className = "",
}: {
  domain: string;
  size?: number;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  const name = domain.replace(/^www\./, "").split(".")[0];
  if (failed) {
    return (
      <span
        aria-hidden
        className={`grid place-items-center rounded-[22%] bg-current/15 font-medium uppercase ${className}`}
        style={{ width: size, height: size, fontSize: size * 0.55 }}
      >
        {name.slice(0, 1)}
      </span>
    );
  }
  return (
    <img
      src={faviconUrl(domain)}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`rounded-[22%] bg-white/90 object-contain ${className}`}
      style={{ width: size, height: size }}
    />
  );
}

/** A named icon, an https image, `site:domain` (that site's icon), or a short emoji; anything else draws nothing. */
export function SpecIcon({
  name,
  size = 18,
  className = "",
}: {
  name?: string;
  size?: number;
  className?: string;
}) {
  if (!name) return null;
  if (name.startsWith("site:"))
    return <SiteIcon domain={name.slice(5)} size={size} className={className} />;
  const Named = ICONS[name];
  if (Named) return <Named size={size} className={className} />;
  const url = safeUrl(name);
  if (url)
    return (
      <img
        src={url}
        alt=""
        width={size}
        height={size}
        className={`rounded-sm object-cover ${className}`}
        style={{ width: size, height: size }}
        referrerPolicy="no-referrer"
      />
    );
  if ([...name].length <= 2)
    return (
      <span aria-hidden className={className} style={{ fontSize: size * 0.9, lineHeight: 1 }}>
        {name}
      </span>
    );
  return null;
}

/** Icons of several sources overlapped, newest on top, with a ring so they read as separate (Hark's "YouTube + Instagram"). */
export function IconStack({
  icons,
  size = 24,
  ring = "ring-[var(--stack-ring,rgb(60_62_74))]",
}: {
  icons: string[];
  size?: number;
  ring?: string;
}) {
  const shown = icons.slice(0, 3);
  return (
    <span
      className="inline-flex shrink-0 items-center"
      role="img"
      aria-label={`${icons.length} sources`}
    >
      {shown.map((n, i) => (
        <span
          key={n + i}
          className={`grid place-items-center overflow-hidden rounded-full ring-2 ${ring}`}
          style={{ width: size, height: size, marginLeft: i ? -size * 0.35 : 0, zIndex: i }}
        >
          <SpecIcon name={n} size={size} />
        </span>
      ))}
    </span>
  );
}
