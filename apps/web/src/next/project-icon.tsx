import {
  BookOpenIcon, BotIcon, BriefcaseIcon, CameraIcon, CarIcon, CodeIcon, DollarSignIcon, FlaskConicalIcon, FolderIcon,
  Gamepad2Icon, GlobeIcon, GraduationCapIcon, HeartIcon, HouseIcon, LeafIcon, MusicIcon, PaletteIcon, RocketIcon,
  ServerIcon, ShoppingCartIcon, StarIcon, TerminalIcon, WrenchIcon, ZapIcon,
} from "lucide-react"

import { cn } from "@/lib/utils"

// A project's icon and colour, picked on its page. The
// daemon keeps only the names; one it does not know here draws the folder. The keys are saved, so never rename one.
export const PROJECT_ICONS = {
  folder: FolderIcon, code: CodeIcon, terminal: TerminalIcon, server: ServerIcon, bot: BotIcon, globe: GlobeIcon,
  book: BookOpenIcon, school: GraduationCapIcon, work: BriefcaseIcon, money: DollarSignIcon, cart: ShoppingCartIcon, home: HouseIcon,
  heart: HeartIcon, star: StarIcon, rocket: RocketIcon, zap: ZapIcon, lab: FlaskConicalIcon, tools: WrenchIcon,
  game: Gamepad2Icon, music: MusicIcon, camera: CameraIcon, art: PaletteIcon, car: CarIcon, leaf: LeafIcon,
} as const

// "theme" follows the theme's accent; the others are mid shades that read on light and dark themes alike.
export const PROJECT_COLORS = {
  theme: "text-ring", red: "text-red-500", orange: "text-orange-500", green: "text-green-500",
  teal: "text-teal-500", sky: "text-sky-500", violet: "text-violet-500", pink: "text-pink-500",
} as const

// className carries the place's own size and its colour for a project with none picked; a picked colour wins.
export function ProjectIcon({ icon, color, className }: { icon?: string; color?: string; className?: string }) {
  // Only P9's own names: "constructor" is on every object.
  const Icon = Object.hasOwn(PROJECT_ICONS, icon ?? "") ? PROJECT_ICONS[icon as keyof typeof PROJECT_ICONS] : FolderIcon
  return <Icon aria-hidden="true" data-icon={icon || "folder"} className={cn("shrink-0", className, Object.hasOwn(PROJECT_COLORS, color ?? "") && PROJECT_COLORS[color as keyof typeof PROJECT_COLORS])} />
}
