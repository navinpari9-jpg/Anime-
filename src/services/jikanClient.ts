import { AnimeService } from './animeService';

export const jikanClient = {
  getSection: AnimeService.getSection,
  searchAnime: AnimeService.searchAnime,
  getAnimeDetails: AnimeService.getAnimeDetails,
  getIconicCharacters: AnimeService.getIconicCharacters,
  searchCharacters: AnimeService.searchCharacters,
  getCharacterDetails: AnimeService.getCharacterDetails,
};

export const jikanDirect = jikanClient;
