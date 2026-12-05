import { Suspense } from "react";
import { BoardSkeleton } from "@/components/dashboard/screen-skeletons";
import { Board } from "@/components/dashboard/screens/board";

export const metadata = { title: "Board" };

export default function BoardPage() {
  // The screen reads its channel and thread from the address, which only the browser has.
  return <Suspense fallback={<BoardSkeleton />}><Board /></Suspense>;
}
