// Adapted from AI Elements (https://github.com/vercel/ai-elements, packages/elements/src/shimmer.tsx),
// Copyright 2023 Vercel, Inc., Apache-2.0 (see LICENSE in this folder). Changed: a CSS animation (styles.css
// `.shimmer`) instead of motion, which the app does not carry.
import type { ReactNode } from 'react'
import { cn } from '../ui/cn'

/** Text with a light passing over it: something is in progress. */
export const Shimmer = ({ children, className }: { children: ReactNode; className?: string }) => (
  <span className={cn('shimmer', className)}>{children}</span>
)
