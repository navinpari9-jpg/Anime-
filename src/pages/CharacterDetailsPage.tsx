import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Heart, MessageSquareText } from 'lucide-react';
import { AnimePoster } from '../components/AnimePoster';
import { ErrorBanner } from '../components/Skeletons';
import { api } from '../services/api';
import type { JikanCharacter } from '../types/anime';

function parseBioSections(about: string | null | undefined): {
  facts: Array<{ label: string; value: string }>;
  narrative: string;
} {
  if (!about) return { facts: [], narrative: '' };
  const lines = about.split('\n');
  const facts: Array<{ label: string; value: string }> = [];
  const narrativeLines: string[] = [];

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      narrativeLines.push('');
      continue;
    }
    const match = line.match(/^([A-Za-z][A-Za-z0-9\s/-]{1,26}):\s+(.+)$/);
    if (match && facts.length < 10 && match[2].length < 120) {
      facts.push({ label: match[1].trim(), value: match[2].trim() });
    } else {
      narrativeLines.push(line);
    }
  }

  return {
    facts,
    narrative: narrativeLines.join('\n').replace(/\n{3,}/g, '\n\n').trim(),
  };
}

export function CharacterDetailsPage() {
  const { id } = useParams();
  const charId = Number(id);
  const navigate = useNavigate();

  const [character, setCharacter] = useState<JikanCharacter | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadCharacter = useCallback(() => {
    if (!Number.isInteger(charId) || charId <= 0) {
      setError('Invalid character ID.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    api
      .getCharacterDetails(charId)
      .then((res) => {
        if (!res.data) {
          setError('Character profile not found.');
          return;
        }
        setCharacter(res.data);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load character profile.'))
      .finally(() => setLoading(false));
  }, [charId]);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    loadCharacter();
  }, [loadCharacter]);

  if (loading) {
    return (
      <div className="mx-auto max-w-[1440px] px-4 py-12 sm:px-6 lg:px-10 animate-pulse">
        <div className="grid grid-cols-1 gap-10 lg:grid-cols-12">
          <div className="aspect-[2/3] rounded-lg bg-[#141414] lg:col-span-3" />
          <div className="space-y-4 lg:col-span-9">
            <div className="h-10 w-1/2 rounded bg-[#181818]" />
            <div className="h-5 w-1/3 rounded bg-[#151515]" />
            <div className="h-48 w-full rounded bg-[#131313]" />
          </div>
        </div>
      </div>
    );
  }

  if (error || !character) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-20">
        <ErrorBanner message={error || 'Character not found.'} onRetry={loadCharacter} />
      </div>
    );
  }

  const primarySeries =
    character.featured_series || character.anime?.[0]?.anime?.title || 'Anime Series';
  const { facts, narrative } = parseBioSections(character.about);
  const japaneseVoices = (character.voices || []).filter((v) => v.language === 'Japanese').slice(0, 2);
  const englishVoices = (character.voices || []).filter((v) => v.language === 'English').slice(0, 2);
  const featuredVoices = [...japaneseVoices, ...englishVoices];

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-10 sm:px-6 lg:px-10">
      <button
        type="button"
        onClick={() => navigate(-1)}
        className="mb-8 inline-flex h-10 items-center gap-2 rounded-md border border-[#252525] bg-[#111111] px-4 text-xs font-medium text-white hover:border-[#404040] cursor-pointer"
      >
        <ArrowLeft className="h-4 w-4" />
        <span>Back</span>
      </button>

      <div className="grid grid-cols-1 gap-10 lg:grid-cols-12">
        {/* Left Column: Portrait + Facts */}
        <div className="lg:col-span-3">
          <div className="aspect-[2/3] w-full overflow-hidden rounded-lg border border-[#252525] bg-[#111111]">
            <AnimePoster
              anime={character}
              alt={character.name}
              title={character.name}
              subtitle={primarySeries}
              objectPosition="top"
              loading="eager"
            />
          </div>

          <dl className="mt-6 divide-y divide-[#1f1f1f] rounded-lg border border-[#252525] bg-[#111111] px-4 text-sm">
            <div className="flex justify-between gap-3 py-3">
              <dt className="text-[#A1A1AA]">Favorites</dt>
              <dd className="inline-flex items-center gap-1.5 font-mono text-white tabular-nums">
                <Heart className="h-3.5 w-3.5 fill-[#E50914] text-[#E50914]" />
                {(character.favorites ?? 0).toLocaleString()}
              </dd>
            </div>
            {character.name_kanji && (
              <div className="flex justify-between gap-3 py-3">
                <dt className="text-[#A1A1AA]">Kanji</dt>
                <dd className="text-right text-white">{character.name_kanji}</dd>
              </div>
            )}
            {facts.slice(0, 7).map((fact, idx) => (
              <div key={idx} className="flex justify-between gap-3 py-3">
                <dt className="text-[#A1A1AA] shrink-0">{fact.label}</dt>
                <dd className="text-right text-white">{fact.value}</dd>
              </div>
            ))}
          </dl>
        </div>

        {/* Right Column: Profile Details */}
        <div className="lg:col-span-9">
          <p className="font-mono text-xs uppercase tracking-[0.16em] text-[#E50914]">
            {primarySeries}
          </p>
          <h1 className="mt-2 font-display text-3xl font-bold text-white sm:text-5xl text-balance">
            {character.name}
          </h1>

          {character.nicknames && character.nicknames.length > 0 && (
            <p className="mt-2 text-sm text-[#A1A1AA]">
              Also known as: {character.nicknames.join(' · ')}
            </p>
          )}

          <div className="mt-6 flex flex-wrap gap-3">
            <Link
              to={`/ai?title=${encodeURIComponent(`${character.name} (${primarySeries})`)}`}
              className="inline-flex h-11 items-center gap-2 rounded-md bg-[#E50914] px-5 text-sm font-medium text-white hover:bg-[#B20710] transition-colors whitespace-nowrap shrink-0"
            >
              <MessageSquareText className="h-4 w-4" />
              <span>Ask ANIME AI about {character.name}</span>
            </Link>
          </div>

          {/* Abilities & Relationships (when present) */}
          {((character.abilities && character.abilities.length > 0) ||
            (character.relationships && character.relationships.length > 0)) && (
            <div className="mt-10 grid grid-cols-1 gap-6 md:grid-cols-2">
              {character.abilities && character.abilities.length > 0 && (
                <div className="rounded-lg border border-[#252525] bg-[#111111] p-6">
                  <h2 className="font-display text-lg font-bold text-white">
                    Signature Abilities
                  </h2>
                  <ul className="mt-4 space-y-2.5 text-sm text-[#D4D4D8]">
                    {character.abilities.map((ability, idx) => (
                      <li key={idx} className="flex items-start gap-2.5">
                        <span className="mt-1.5 h-1.5 w-1.5 rounded-full bg-[#E50914] shrink-0" />
                        <span>{ability}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {character.relationships && character.relationships.length > 0 && (
                <div className="rounded-lg border border-[#252525] bg-[#111111] p-6">
                  <h2 className="font-display text-lg font-bold text-white">
                    Key Relationships
                  </h2>
                  <ul className="mt-4 space-y-2.5 text-sm text-[#D4D4D8]">
                    {character.relationships.map((rel, idx) => (
                      <li key={idx} className="flex items-start gap-2.5">
                        <span className="mt-1.5 h-1.5 w-1.5 rounded-full bg-[#71717A] shrink-0" />
                        <span>{rel}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* Biography */}
          <div className="mt-10 border-t border-[#252525] pt-8">
            <h2 className="font-display text-xl font-bold text-white">Biography</h2>
            <p className="mt-3 max-w-3xl text-sm leading-relaxed text-[#D4D4D8] whitespace-pre-line sm:text-base">
              {narrative || character.about || 'Detailed biography is currently being archived.'}
            </p>
          </div>

          {/* Anime Appearances */}
          {character.anime && character.anime.length > 0 && (
            <div className="mt-12 border-t border-[#252525] pt-8">
              <h2 className="mb-5 font-display text-xl font-bold text-white">
                Anime Appearances
              </h2>
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                {character.anime.slice(0, 10).map((entry) => (
                  <Link
                    key={`${entry.anime.mal_id}-${entry.role}`}
                    to={`/anime/${entry.anime.mal_id}`}
                    className="group overflow-hidden rounded-lg border border-[#252525] bg-[#111111] transition-colors hover:border-[#3d3d3d]"
                  >
                    <div className="aspect-[2/3] w-full overflow-hidden bg-[#181818]">
                      <AnimePoster
                        anime={entry.anime}
                        alt={entry.anime.title}
                        title={entry.anime.title}
                        subtitle={entry.role}
                        imgClassName="transition-transform duration-300 group-hover:scale-105"
                      />
                    </div>
                    <div className="p-3">
                      <p className="font-display text-xs font-semibold text-white group-hover:text-[#E50914] line-clamp-2">
                        {entry.anime.title}
                      </p>
                      <p className="mt-1 text-[11px] text-[#A1A1AA]">{entry.role}</p>
                    </div>
                  </Link>
                ))}
              </div>
            </div>
          )}

          {/* Voice Cast */}
          {featuredVoices.length > 0 && (
            <div className="mt-12 border-t border-[#252525] pt-8">
              <h2 className="mb-5 font-display text-xl font-bold text-white">Voice Cast</h2>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {featuredVoices.map((voice) => (
                  <div
                    key={`${voice.person.mal_id}-${voice.language}`}
                    className="flex items-center gap-3 rounded-lg border border-[#252525] bg-[#111111] p-3"
                  >
                    <div className="aspect-[2/3] w-11 shrink-0 overflow-hidden rounded bg-[#181818]">
                      <AnimePoster
                        anime={voice.person}
                        alt={voice.person.name}
                        title={voice.person.name}
                        objectPosition="top"
                        compact
                      />
                    </div>
                    <div className="min-w-0">
                      <p className="truncate font-display text-sm font-semibold text-white">
                        {voice.person.name}
                      </p>
                      <p className="mt-0.5 text-xs text-[#A1A1AA]">{voice.language}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
