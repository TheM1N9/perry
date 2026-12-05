import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Gallery } from "./gallery";

export const metadata: Metadata = { title: "UI gallery", robots: { index: false, follow: false } };

/**
 * Perry's shared UI primitives on one page, in every state, for the foundations check
 * (artifacts/ux-foundations) and for anyone building on them. Not part of the product: it is a 404 unless the
 * server runs with PERRY_UX_GALLERY=1. It shows only made-up content and reads nothing from Perry.
 */
export default async function UxGalleryPage() {
  await connection();
  if (process.env.PERRY_UX_GALLERY !== "1") notFound();
  return <Gallery />;
}
