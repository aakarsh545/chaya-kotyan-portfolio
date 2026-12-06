import React, { useRef } from 'react';
import { bookCopy as content } from '../bookCopy';
import { Flower } from './Flower';
import { GlyphPortrait } from './GlyphPortrait';

// The photos the letters reform into, in order. One photo per stretch of scrolling.
const PHOTOS = ['01', '02', '03', '05', '06', '07', '08', '09', '10', '11', '12'].map(
  (id) => `/assets/photos/photo-${id}.webp`
);
// How much scrolling each photo gets, in viewport heights
const VH_PER_PHOTO = 70;

export const Portraits: React.FC = () => {
  const scrollRef = useRef<HTMLDivElement>(null);

  return (
    <section className="relative w-full peach-wash-portraits text-midnight pt-12 md:pt-24 border-b border-peach/40 overflow-x-clip">
      {/* Decorative blooming flower accents along the margins */}
      <div className="absolute top-8 -right-8 pointer-events-none opacity-85">
        <Flower type="peach-blossom" size={130} rotation={20} seed={11} />
      </div>
      <div className="absolute top-1/3 -left-8 pointer-events-none opacity-80">
        <Flower type="peach-blossom" size={120} rotation={-30} seed={12} />
      </div>

      {/* SECTION INTRO */}
      <div className="relative z-10 w-full max-w-xl mx-auto px-4 sm:px-6 mb-8 text-center">
        <span className="text-[10px] sm:text-[11px] font-sans tracking-[0.3em] text-saree uppercase font-semibold block">
          {content.portraits.label}
        </span>
        <h2 className="font-bodoni text-4xl sm:text-5xl md:text-6xl text-midnight mt-1 font-normal">
          {content.portraits.title}
        </h2>
        <div className="w-16 h-0.5 bg-peach mx-auto my-3" />
        <p className="font-editorial italic text-base sm:text-lg text-saree/85 max-w-md mx-auto">
          {content.portraits.subtitle}
        </p>
      </div>

      {/* The letters reform into each photo as you scroll. The canvas stays pinned while the section scrolls. */}
      <div
        ref={scrollRef}
        className="relative"
        style={{ height: `calc(100dvh + ${(PHOTOS.length - 1) * VH_PER_PHOTO}dvh)` }}
        data-snap-steps={PHOTOS.length - 1}
      >
        <div className="sticky top-0 h-[100dvh] w-full overflow-hidden bg-midnight">
          <div className="absolute inset-0">
            <GlyphPortrait images={PHOTOS} scrollRef={scrollRef} />
          </div>
        </div>
      </div>
    </section>
  );
};
