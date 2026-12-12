import type { Ref } from "react";

/** What every step of the welcome page is given by the page around it. */
export type StepProps = {
  /** Perry's speech bubble: what he says, after an optional delay in ms. */
  say: (text: string, delay?: number) => void;
  next: () => void;
  back: () => void;
  /** The step's headline takes focus when the step arrives. */
  heading: Ref<HTMLHeadingElement>;
};

/** What the owner has said on "Make it yours", kept by the page so Back and Next do not lose it. */
export type Draft = {
  call: string;
  /** A PERSONALITIES id; null keeps the personality as it is saved. */
  preset: string | null;
  help: string[];
  /** The step was gone through (not skipped), so its answers are saved at the end. */
  answered: boolean;
};
