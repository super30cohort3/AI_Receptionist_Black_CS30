# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Indian small and medium businesses, especially clinics and service businesses, using Nixi to answer calls and manage appointments.

## Product Purpose

NIVARA provides an always-on AI receptionist experience that answers calls, supports Hindi, English, and Hinglish, checks availability, manages appointments, and sends WhatsApp confirmations.

## Positioning

Nixi is a friendly, 24/7 digital receptionist designed for Indian businesses, with localized language support and appointment and WhatsApp workflows.

## Operating Context

Visitors discover NIVARA through the marketing website, explore Nixi's 3D mascot and simulated demo, submit business-interest information, and staff users can access login and booking-management workflows.

## Capabilities and Constraints

- Existing marketing, navigation, login, join, bookings, team, virtual, and Nixi routes must remain intact.
- Nixi supports English, Hindi, and Hinglish.
- Appointment discovery, booking flows, and WhatsApp confirmation workflows must be preserved.
- The 3D mascot, floating Nixi experience, and existing demo interactions must remain functional.
- The project uses Next.js, React, Three.js/React Three Fiber, Supabase, and Tailwind CSS.
- ElevenLabs TTS may be configured server-side; browser speech synthesis remains a fallback.

## Brand Commitments

- Brand name: NIVARA.
- Mascot name: Nixi.
- Existing tagline and positioning: “Care. Anytime.”
- Preserve the existing visual identity, Nixi mascot assets, and friendly receptionist personality unless a separately approved redesign changes them.

## Evidence on Hand

- Marketing entry point: `app/page.tsx`
- Nixi 3D and voice interaction: `app/nixi/page.tsx`
- 3D mascot implementation: `components/Nixi3D.tsx`
- Nixi 3D and mascot assets: `public/models/`, `public/nixi.jpg`, and related public assets
- Backend and route documentation: `supabase/BACKEND.md`
- README setup instructions: `README.md`

## Product Principles

- Preserve existing functionality and workflows while refining focused surfaces.
- Make Nixi feel warm, clear, and useful for Indian business customers.
- Keep server credentials and sensitive integrations out of frontend code.
- Preserve localized language choices and accessible fallbacks.
- Treat incumbent visual identity and routes as constraints unless explicitly redesigned.

## Accessibility & Inclusion

- Preserve English, Hindi, and Hinglish language selection.
- Preserve text and browser-compatible fallbacks for speech and 3D experiences.
- Maintain keyboard and accessible control patterns when refining or extending interfaces.
