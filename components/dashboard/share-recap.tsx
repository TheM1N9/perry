"use client";

import { DownloadIcon, ShareIcon } from "lucide-react";
import { useState } from "react";
import type { Recap } from "@/convex/lib/notices";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

export function recapStats(counts: Recap) {
  return [
    [counts.replies, "Replies"], [counts.jobs, "Jobs run"], [counts.meetings, "Meetings written up"],
    [counts.todos, "To-dos cleared"], [counts.promises, "Promises kept"],
  ] as const;
}

/** Draw a fresh postcard from an explicit list of numbers. Never capture the private page or notice. */
function Postcard({ counts, year }: { counts: Recap; year?: number }) {
  const [image, setImage] = useState<string>();
  const [failed, setFailed] = useState(false);
  const title = year ? `My ${year} with Perry` : "My week with Perry";
  const stats = recapStats(counts);
  const draw = (art: HTMLImageElement) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1080;
    canvas.height = 1080;
    const ctx = canvas.getContext("2d");
    if (!ctx) return setFailed(true);
    const sky = ctx.createLinearGradient(0, 0, 0, 1080);
    sky.addColorStop(0, "#d9f5ef");
    sky.addColorStop(1, "#fff8e8");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, 1080, 1080);
    ctx.drawImage(art, 340, 20, 400, 400);
    ctx.fillStyle = "#164743";
    ctx.textAlign = "center";
    ctx.font = "bold 78px Georgia, serif";
    ctx.fillText(title, 540, 494, 970);
    stats.forEach(([value, label], i) => {
      const y = 614 + i * 90;
      ctx.textAlign = "left";
      ctx.font = "42px system-ui";
      ctx.fillText(label, 140, y);
      ctx.textAlign = "right";
      ctx.font = "bold 48px system-ui";
      ctx.fillText(value.toLocaleString(), 940, y, 300);
    });
    setImage(canvas.toDataURL("image/png"));
  };
  return <>
    <DialogHeader>
      <DialogTitle>Share an image</DialogTitle>
      <DialogDescription>Only these counts appear. Save the image, then choose where to share it.</DialogDescription>
    </DialogHeader>
    {failed ? <p role="alert">Couldn’t make the image. Close this preview and try again.</p> : image ? <>
      <img className="w-full rounded-lg" src={image} alt={title + ". " + stats.map(([n, label]) => `${label} ${n}`).join(", ")} />
      <Button nativeButton={false} render={<a href={image} download={`perry-${year ?? "week"}.png`} />}><DownloadIcon /> Save PNG</Button>
    </> : <img alt="Preparing image…" className="mx-auto size-24" src="/onboarding/perry-cheer.webp" onLoad={e => draw(e.currentTarget)} onError={() => setFailed(true)} />}
  </>;
}

export function ShareRecap({ counts, year }: { counts: Recap; year?: number }) {
  return <Dialog>
    <DialogTrigger render={<Button variant="outline" size={year ? "default" : "sm"} />}><ShareIcon /> Share</DialogTrigger>
    <DialogContent><Postcard counts={counts} year={year} /></DialogContent>
  </Dialog>;
}
