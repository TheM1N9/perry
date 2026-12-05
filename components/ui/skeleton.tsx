import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

/*
 * Something standing in for content that is loading, shaped like it: the same height, width and corners, so
 * nothing moves when the real thing arrives. It breathes slowly (app/globals.css) and stops under reduced motion.
 * Screen readers skip the shapes, unless one carries its own role or label; otherwise put role="status" and a
 * label on the group that holds them.
 */
const skeletonVariants = cva("bg-muted", {
  variants: {
    shape: {
      /** A box: a thumbnail, a card, a chart. */
      block: "rounded-md",
      /** A line of text: a bar the height of the letters, taking a whole line's height with its margins. */
      text: "my-[0.2lh] h-[0.6lh] rounded-sm",
      /** An avatar or an icon. */
      circle: "aspect-square rounded-full",
      /** A badge or a chip. */
      pill: "rounded-full",
    },
  },
  defaultVariants: { shape: "block" },
})

function Skeleton({
  className,
  shape,
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof skeletonVariants>) {
  return (
    <div
      data-slot="skeleton"
      aria-hidden={props.role || props["aria-label"] || props["aria-labelledby"] ? undefined : true}
      className={cn(skeletonVariants({ shape }), className)}
      {...props}
    />
  )
}

/**
 * A paragraph that is loading: `lines` lines at the size of the text around it (set the text size on it or a
 * parent), the last one shorter, as a paragraph's is.
 */
function SkeletonText({
  lines = 2,
  className,
  ...props
}: React.ComponentProps<"div"> & { lines?: number }) {
  return (
    <div data-slot="skeleton-text" aria-hidden className={cn("flex flex-col", className)} {...props}>
      {Array.from({ length: lines }, (_, index) => (
        <Skeleton
          key={index}
          shape="text"
          className={index === lines - 1 && lines > 1 ? "w-3/5" : "w-full"}
        />
      ))}
    </div>
  )
}

export { Skeleton, SkeletonText, skeletonVariants }
