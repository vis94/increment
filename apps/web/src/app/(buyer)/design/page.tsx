'use client';

import { toast } from 'sonner';
import { CalendarDays, Heart, MapPin, Search, Ticket } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/EmptyState';
import { Money } from '@/components/Money';
import { Spinner } from '@/components/Spinner';

// Internal living styleguide for the Phase 8 buyer design system. Not linked in nav; proves the
// tokens + core components render correctly. Mounts inside the (buyer) layout, which already
// provides the light/lime theme wrapper + fonts.
export default function DesignSystemPage() {
  return (
    <div className="mx-auto max-w-5xl px-6 py-12 space-y-12">
        <header className="space-y-2">
          <Badge variant="accent">Phase 8 · W1</Badge>
          <h1 className="text-4xl font-extrabold tracking-tight">Increment design system</h1>
          <p className="text-muted-foreground max-w-xl">
            Buyer surface — light, editorial, lime-green accent. Hanken Grotesk + JetBrains Mono,
            built on Tailwind v4 + shadcn/ui. This page is the living reference; every buyer page
            snaps onto these tokens and components.
          </p>
        </header>

        <Section title="Color tokens">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Swatch name="background" className="bg-background border border-border" />
            <Swatch name="card" className="bg-card" />
            <Swatch name="secondary" className="bg-secondary" />
            <Swatch name="primary" className="bg-primary" />
            <Swatch name="accent" className="bg-accent" />
            <Swatch name="success" className="bg-success" />
            <Swatch name="warning" className="bg-warning" />
            <Swatch name="destructive" className="bg-destructive" />
          </div>
        </Section>

        <Section title="Typography">
          <div className="space-y-2">
            <p className="text-4xl font-medium tracking-tight">Display · Midnight Bass Sessions</p>
            <p className="text-2xl font-medium tracking-tight">H1 · Find your next night out</p>
            <p className="text-xl font-medium">H2 · Upcoming in San Francisco</p>
            <p className="text-base">Body · Tickets to events across the country.</p>
            <p className="text-sm text-muted-foreground">Small / muted · The Midway · SoMa</p>
            <p className="text-sm font-medium text-accent">Accent date · Sat, Jun 20 · 9:00 PM</p>
          </div>
        </Section>

        <Section title="Buttons">
          <div className="flex flex-wrap items-center gap-3">
            <Button>Get tickets</Button>
            <Button variant="secondary">Secondary</Button>
            <Button variant="outline">Outline</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="danger">Cancel order</Button>
            <Button variant="link">Learn more</Button>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button size="sm">Small</Button>
            <Button>Default</Button>
            <Button size="lg">Large</Button>
            <Button size="pill" className="gap-2">
              <Search className="size-4" /> Search
            </Button>
            <Button size="icon" variant="secondary" aria-label="Save">
              <Heart className="size-4" />
            </Button>
            <Button disabled>
              <Spinner /> Processing…
            </Button>
          </div>
        </Section>

        <Section title="Badges / status">
          <div className="flex flex-wrap items-center gap-3">
            <Badge variant="accent">Featured</Badge>
            <Badge>General</Badge>
            <Badge variant="outline">Draft</Badge>
            <Badge variant="success">Paid</Badge>
            <Badge variant="warning">Processing</Badge>
            <Badge variant="danger">Sold out</Badge>
          </div>
        </Section>

        <Section title="Form controls">
          <div className="grid max-w-md gap-4">
            <div className="grid gap-2">
              <Label htmlFor="sg-email">Email</Label>
              <Input id="sg-email" type="email" placeholder="you@example.com" />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="sg-q">Search events</Label>
              <Input id="sg-q" placeholder="Search events, artists or venues" />
            </div>
          </div>
        </Section>

        <Section title="Cards">
          <div className="grid gap-4 sm:grid-cols-2">
            <Card>
              <CardHeader>
                <Badge variant="accent" className="mb-1">
                  <CalendarDays /> Sat, Jun 20
                </Badge>
                <CardTitle className="text-lg">Midnight Bass: Warehouse Sessions</CardTitle>
                <CardDescription className="flex items-center gap-1">
                  <MapPin className="size-3.5" /> The Midway · SoMa
                </CardDescription>
              </CardHeader>
              <CardContent>
                <p className="text-sm">
                  From <Money cents={3500} className="font-medium" />{' '}
                  <span className="text-muted-foreground">/ GA</span>
                </p>
              </CardContent>
              <CardFooter className="gap-2">
                <Button className="flex-1">
                  <Ticket /> Get tickets
                </Button>
                <Button variant="secondary" size="icon" aria-label="Save">
                  <Heart />
                </Button>
              </CardFooter>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-lg">Loading state</CardTitle>
                <CardDescription>Skeletons, never layout-shifting spinners.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <Skeleton className="h-32 w-full rounded-lg" />
                <Skeleton className="h-4 w-2/3" />
                <Skeleton className="h-4 w-1/3" />
              </CardContent>
            </Card>
          </div>
        </Section>

        <Section title="Feedback">
          <div className="flex flex-wrap gap-3">
            <Button variant="secondary" onClick={() => toast.success('Tickets sent to your email')}>
              Success toast
            </Button>
            <Button
              variant="secondary"
              onClick={() => toast.error('Card declined — try another payment method')}
            >
              Error toast
            </Button>
          </div>
          <Separator className="my-2" />
          <EmptyState
            icon={<Ticket />}
            title="No events yet"
            description="When organizers publish events near you, they'll show up here."
            action={<Button size="sm">Browse all events</Button>}
          />
        </Section>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-4">
      <h2 className="text-sm font-medium uppercase tracking-wider text-muted-foreground">
        {title}
      </h2>
      <div className="space-y-4">{children}</div>
    </section>
  );
}

function Swatch({ name, className }: { name: string; className: string }) {
  return (
    <div className="space-y-1.5">
      <div className={`h-16 rounded-lg ${className}`} />
      <p className="text-xs text-muted-foreground">{name}</p>
    </div>
  );
}
