/** 등장 캐릭터 (자체 제작 SVG — components/art/Animal.tsx) */

export const ANIMALS = [
  { id: "fox", name: "여우" },
  { id: "rabbit", name: "토끼" },
  { id: "redpanda", name: "레서판다" },
  { id: "duck", name: "오리" },
  { id: "bear", name: "곰" },
  { id: "squirrel", name: "다람쥐" },
  { id: "hedgehog", name: "고슴도치" },
  { id: "penguin", name: "펭귄" },
  { id: "wolf", name: "늑대" },
  { id: "owl", name: "부엉이" },
  { id: "deer", name: "사슴" },
  { id: "cat", name: "고양이" },
] as const;

export type AnimalId = (typeof ANIMALS)[number]["id"];

export const ANIMAL_IDS = ANIMALS.map((a) => a.id) as AnimalId[];

export function animalName(id: string): string {
  return ANIMALS.find((a) => a.id === id)?.name ?? "동물 친구";
}

export function isAnimalId(v: string): v is AnimalId {
  return (ANIMAL_IDS as string[]).includes(v);
}

export const CHEERS = [
  { id: "fighting", text: "힘내!" },
  { id: "almost", text: "거의 다 왔어!" },
  { id: "best", text: "우리 모둠 최고!" },
  { id: "slowly", text: "천천히 계산해 봐!" },
] as const;

export type CheerId = (typeof CHEERS)[number]["id"];
