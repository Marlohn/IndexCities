import { hash32 } from '../core/rng.ts';

/**
 * Names are derived lazily from the Sim's stable id via hash32. This gives every
 * individual a consistent identity in the chronicle at zero memory cost, which
 * matters when a city holds hundreds of thousands of Sims across 80 years.
 */

const FIRST_M = [
  'Joao', 'Pedro', 'Lucas', 'Gabriel', 'Rafael', 'Mateus', 'Bruno', 'Felipe',
  'Thiago', 'Daniel', 'Gustavo', 'Leonardo', 'Marcos', 'Paulo', 'Andre',
  'Carlos', 'Eduardo', 'Fernando', 'Henrique', 'Igor', 'Julio', 'Kaique',
  'Leandro', 'Murilo', 'Nicolas', 'Otavio', 'Ricardo', 'Samuel', 'Vitor',
  'Wesley', 'Yuri', 'Caio', 'Diego', 'Enzo', 'Fabio', 'Guilherme', 'Hugo',
  'Ivan', 'Jonas', 'Kauan', 'Lorenzo', 'Miguel', 'Nathan', 'Oscar', 'Pietro',
  'Renan', 'Sergio', 'Tomas', 'Victor', 'William', 'Arthur', 'Breno', 'Cesar',
  'Davilson', 'Emerson', 'Fabricio', 'Gilberto', 'Heitor', 'Ismael', 'Joaquim',
];

const FIRST_F = [
  'Maria', 'Ana', 'Julia', 'Beatriz', 'Camila', 'Larissa', 'Fernanda', 'Gabriela',
  'Helena', 'Isabela', 'Jessica', 'Karina', 'Leticia', 'Mariana', 'Natalia',
  'Olivia', 'Patricia', 'Queila', 'Renata', 'Sabrina', 'Tatiane', 'Ursula',
  'Vanessa', 'Wendy', 'Yasmin', 'Zelia', 'Alice', 'Bruna', 'Carla', 'Daniela',
  'Eduarda', 'Flavia', 'Giovana', 'Heloisa', 'Ingrid', 'Joana', 'Kelly',
  'Luana', 'Michele', 'Nicole', 'Paula', 'Raquel', 'Sofia', 'Talia', 'Valeria',
  'Vitoria', 'Amanda', 'Barbara', 'Carolina', 'Debora', 'Eliane', 'Fatima',
  'Graziela', 'Ivone', 'Janaina', 'Katia', 'Lucia', 'Marta', 'Neusa', 'Rosa',
];

const LAST = [
  'Silva', 'Santos', 'Oliveira', 'Souza', 'Rodrigues', 'Ferreira', 'Alves',
  'Pereira', 'Lima', 'Gomes', 'Costa', 'Ribeiro', 'Martins', 'Carvalho',
  'Almeida', 'Lopes', 'Soares', 'Fernandes', 'Vieira', 'Barbosa', 'Rocha',
  'Dias', 'Nascimento', 'Andrade', 'Moreira', 'Nunes', 'Marques', 'Machado',
  'Mendes', 'Freitas', 'Cardoso', 'Ramos', 'Goncalves', 'Santana', 'Teixeira',
  'Araujo', 'Pinto', 'Moura', 'Cavalcanti', 'Monteiro', 'Campos', 'Batista',
  'Correia', 'Miranda', 'Tavares', 'Fonseca', 'Rezende', 'Brito', 'Pires',
  'Farias', 'Bezerra', 'Moraes', 'Siqueira', 'Duarte', 'Vasconcelos',
  'Queiroz', 'Borges', 'Medeiros', 'Castro', 'Peixoto', 'Macedo', 'Neves',
];

export function firstName(id: number, sex: number): string {
  const list = sex === 1 ? FIRST_F : FIRST_M;
  return list[hash32(id * 2654435761 + 17) % list.length];
}

export function lastName(id: number): string {
  return LAST[hash32(id * 40503 + 91) % LAST.length];
}

export function fullName(id: number, sex: number): string {
  return `${firstName(id, sex)} ${lastName(id)}`;
}

export const FIRST_NAME_COUNT = { male: FIRST_M.length, female: FIRST_F.length };
