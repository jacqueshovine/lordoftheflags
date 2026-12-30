import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import { shuffle, preloadFlags } from '@/utils/helpers';
import { track } from '@/utils/tracking';
import flags from '@/data/countries.json';
import classicMode from '@/modes/classic.js';
import timerMode from '@/modes/timer.js';

export const useGameStore = defineStore('game', () => {
  // ========================================================================================================================
  // STATE -- State = Data (Variables)
  // ========================================================================================================================
  const modes = { classic: classicMode, timer: timerMode };
  const currentMode = ref(classicMode);
  const gameRunning = ref(false);
  const gameEnding = ref(false);
  const loading = ref(false);
  const currentFilter = ref(null);
  const shuffledFlags = ref([]);
  const roundsLeft = ref(0);
  const currentScore = ref(0);
  const selectedAnswer = ref(null);
  const flagToGuess = ref(null);
  const flagPossibilities = ref([]);
  const roundCount = ref(0);
  
  // Keep references to preloaded images to prevent garbage collection
  const preloadedImages = ref([]);

  // Pending "next round" timeout, kept so it can be cancelled when leaving a game
  let nextRoundTimeout = null;
  
  // Scores organized by mode, then by region (initialized dynamically in setMode)
  const maxAchievedScores = ref({});

  // A "region" can be a continent (flag.continent) or a group (flag.groups)
  function flagMatchesRegion(flag, region) {
    return flag.continent === region || Boolean(flag.groups?.includes(region));
  }

  // ========================================================================================================================
  // GETTERS -- Computed/Derived Values (Read-only)
  // ========================================================================================================================
  const getRegions = computed(() => [
    ...(currentMode.value?.regions || []),
    ...(currentMode.value?.groups || [])
  ]);

  const getFilteredFlags = computed(() => {
    if (currentFilter.value) {
      return flags.filter(flag => flagMatchesRegion(flag, currentFilter.value));
    }
    return flags;
  });

  const getRegionScores = computed(() => {
    const scores = {};
    const modeId = currentMode.value?.id;

    getRegions.value.forEach(region => {
      const maxPossible = region === 'World'
        ? flags.length
        : flags.filter(f => flagMatchesRegion(f, region)).length;
      
      scores[region] = {
        maxPossible,
        maxAchieved: maxAchievedScores.value[modeId]?.[region] || 0
      };
    });
    
    return scores;
  });

  const getCurrentRegion = computed(() => currentFilter.value || 'World');

  const getCurrentMaxScore = computed(() => {
    return getRegionScores.value[getCurrentRegion.value]?.maxAchieved || 0;
  });

  const getTotalRounds = computed(() => getFilteredFlags.value.length);

  const getCurrentRound = computed(() => {
    return currentMode.value.getCurrentRound(getTotalRounds.value, roundsLeft.value, roundCount.value);
  });

  // ========================================================================================================================
  // ACTIONS -- Methods : Write (Functions that can modify state)
  // ========================================================================================================================
  function setMode(mode) {
    currentMode.value = mode;
    
    // Initialize scores for this mode if they don't exist
    if (!maxAchievedScores.value[mode.id]) {
      // The object will look like: { 'World': 0, 'Africa': 0, 'Commonwealth': 0, ... }
      maxAchievedScores.value[mode.id] = Object.fromEntries(
        getRegions.value.map(region => [region, 0])
      );
    }
  }

  // Send a game lifecycle event with the context shared by all of them
  function trackGame(event, params = {}) {
    track(event, {
      game_mode: currentMode.value.id,
      game_region: getCurrentRegion.value,
      ...params
    });
  }

  async function initGame(filter = null) {
    currentFilter.value = filter;
    shuffledFlags.value = shuffle([...getFilteredFlags.value]);
    loading.value = true;
    currentScore.value = 0;
    roundCount.value = 0;

    // Preload ALL flags from the filtered set (since any can appear as wrong answers)
    // Keep references to prevent garbage collection and ensure they stay cached
    preloadedImages.value = await preloadFlags(getFilteredFlags.value);

    loading.value = false;
    gameRunning.value = true;

    // Let the mode decide how many rounds
    roundsLeft.value = currentMode.value.initRounds(shuffledFlags.value.length);

    trackGame('game_started');

    nextRound();
  }

  function nextRound() {
    if (roundsLeft.value <= 0) {
      endGame();
      return;
    }

    // Pick the next flag to guess
    const currentIndex = shuffledFlags.value.length - roundsLeft.value;
    flagToGuess.value = currentMode.value.pickNextFlag(shuffledFlags.value, currentIndex, flagToGuess.value);
    
    // Update round tracking
    roundCount.value++;
    if (roundsLeft.value !== Infinity) {
      roundsLeft.value--;
    }

    // Get wrong answers based on mode setting
    const wrongCount = currentMode.value.wrongAnswersCount || 3;
    let flagList = shuffle([...getFilteredFlags.value]);
    const wrongFlags = flagList
      .filter(flag => flag.code !== flagToGuess.value.code)
      .slice(0, wrongCount);

    // Combine correct answer with wrong answers and shuffle
    flagPossibilities.value = shuffle([
      flagToGuess.value,
      ...wrongFlags,
    ]);
  }

  function checkAnswer(selectedFlag) {
    selectedAnswer.value = selectedFlag.code;
    const isCorrect = selectedFlag.code === flagToGuess.value.code;
    
    if (isCorrect) {
      currentScore.value++;
    }

    // Send tracking event
    track('flag_answered', { flag_country: flagToGuess.value.code, flag_is_correct: isCorrect });
    
    const delay = currentMode.value?.feedbackDelay || 1500;
    nextRoundTimeout = setTimeout(() => {
      selectedAnswer.value = null;
      flagToGuess.value = null;
      nextRound();
    }, delay);
  }

  function endGame() {
    gameEnding.value = true;
    trackGame('game_completed', { game_score: currentScore.value });
  }

  function resetGame(playAgain = false) {
    clearTimeout(nextRoundTimeout);

    // Leaving a game that hasn't reached its end means the player quit
    if (gameRunning.value && !gameEnding.value) {
      trackGame('game_aborted', { game_score: currentScore.value });
    }

    // Update the max score for the current mode and region
    const modeId = currentMode.value?.id;
    const region = getCurrentRegion.value;
    
    if (modeId && currentScore.value > maxAchievedScores.value[modeId][region]) {
      maxAchievedScores.value[modeId][region] = currentScore.value;
    }
    
    currentScore.value = 0;
    gameRunning.value = false;
    gameEnding.value = false;
    roundCount.value = 0;
    shuffledFlags.value = [];
    roundsLeft.value = 0;
    currentScore.value = 0;
    selectedAnswer.value = null;
    flagToGuess.value = null;
    flagPossibilities.value = [];
    preloadedImages.value = [];

    if (playAgain) {
      initGame(currentFilter.value);
    } else {
      currentFilter.value = null;
    }
  }

  // Initialize default mode's scores on store setup
  setMode(classicMode);

  return {
    // State
    modes,
    currentMode,
    gameRunning,
    gameEnding,
    loading,
    currentFilter,
    roundsLeft,
    currentScore,
    selectedAnswer,
    flagToGuess,
    flagPossibilities,
    maxAchievedScores,
    
    // Getters
    getRegions,
    getFilteredFlags,
    getRegionScores,
    getCurrentRegion,
    getCurrentMaxScore,
    getTotalRounds,
    getCurrentRound,
    
    // Actions
    setMode,
    initGame,
    nextRound,
    checkAnswer,
    endGame,
    resetGame
  };
});
