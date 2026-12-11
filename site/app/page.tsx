import { Features } from "@/components/landing/Features";
import { Hero } from "@/components/landing/Hero";
import { Nav } from "@/components/landing/Nav";
import { Close, Everyday, Footer, Privacy } from "@/components/landing/Rest";

/*
 * A character-led hero (Perry in clay on his name), then each feature as a
 * chapter of numbered notes beside a real screen on a painted backdrop, the
 * everyday things, privacy, and the install.
 */
export default function Page() {
  return (
    <>
      <Nav />
      <main id="main">
        <Hero />
        <Features />
        <Everyday />
        <Privacy />
        <Close />
      </main>
      <Footer />
    </>
  );
}
