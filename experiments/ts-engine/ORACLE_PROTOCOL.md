# Protocolo do oráculo de equivalência (experimento TS × motor oficial C#)

Registrado em 2026-12-06. Ferramenta: `tools/compare_census.ts`. Saída bruta das
rodadas em `tmp/ts_census_last.txt` e `tmp/official_census_last.txt`.

## 1. Objetivo

Responder, com números reproduzíveis, à pergunta: **o motor TypeScript do
experimento se comporta como o motor oficial?** Não se procura igualdade de
estado (impossível), e sim equivalência *comportamental*: as mesmas invariantes
valem, as distribuições de estado são da mesma forma, os fluxos por Sim-dia têm a
mesma ordem de grandeza e o custo por Sim-dia é coerente com o nível de detalhe
de cada motor.

## 2. Por que a comparação é comportamental e não bit a bit

- **Modelos diferentes.** O TS é orientado a eventos: cada Sim planeja o dia,
  executa uma cadeia `DAILY → DEPART → ARRIVE → SHIFT_END → SHOP → HOME` e a
  posição em qualquer minuto é derivada analiticamente do itinerário. O oficial
  dá passos fixos de 2 s e simula veículos como entidades, faixas, filas,
  semáforos, travessias e obras.
- **Cenários diferentes.** O censo oficial roda as fixtures do headless
  (`cycle`, uma cidade montada em `CityCycleTests`, com 47–48 Sims; ou `grid`).
  O censo do TS gera uma cidade de 10 mil Sims a partir da semente. **Mesma
  semente não significa mesma cidade**: os geradores e os sorteios são outros.
- **Escalas diferentes.** População 48 × 10.106; moedas e níveis de preço
  próprios de cada modelo (R$ anuais no TS, unidades de *tuning* no oficial).
- **O que pode ser igual:** invariantes (população viva, contabilidade,
  oferta monetária), distribuição de estados no tempo, taxas por Sim-dia e
  resposta causal a estímulos. É isso que o protocolo mede.

## 3. Cenários comparados

| | Experimento TS | Oficial C# |
|---|---|---|
| Comando | `node src/run.ts census --pop 10000 --years 1 --seed 42` | `dotnet run -c Release --no-build -- census cycle --days=7 --seed=42` |
| Cidade | gerada da semente, malha em grade | fixture `cycle` (obras reais), 42 veículos |
| Sims vivos (média) | 10.106 | 47,6 |
| Janela | 30 dias (o censo do TS limita a 30) | 7 dias medidos + 2 de aquecimento |

O censo do TS amostra o estado **uma vez por dia, às 10:00**. O oficial amostra
**a cada 2 s durante o dia inteiro** (302.400 passos, 14.379.757 amostras de
cidadãos). Para comparar a distribuição de estados como grandezas iguais, a
ferramenta percorre os mesmos 30 dias do TS e amostra a cada 10 minutos via
`positionAt` (43.657.632 amostras Sim-minuto, ~2 s), sem alterar `src/`.

## 4. Métricas comparáveis e diferença aceitável

Valores da rodada real (`node tools/compare_census.ts`, 7 dias oficiais).

| Métrica | TS | Oficial | Razão | Aceitável | Por quê |
|---|---:|---:|---:|---|---|
| ms por Sim-dia | 0,0020 | 464,8 | 2,3e5 | ≥ 100× | O oficial paga veículos, filas e semáforos por passo de 2 s; o TS salta de evento em evento. A faixa é larga de propósito: o tempo de parede varia com a carga da máquina (já medimos 1,3e4 num dia isolado e 3,0e5 numa rodada de 7 dias mais lenta). |
| fração do tempo parado (casa+trabalho) | 96,1% | 92,6% | 1,04 | ±5 p.p. | Fixtures, definições e populações diferentes; 5 p.p. ainda pega um erro grosseiro (ex.: cidade que nunca dorme ou nunca sai). |
| fração andando | 0,9% | 1,1% | 0,79 | ±5 p.p. | Idem; a fração é pequena, então o limite útil é em pontos percentuais, não em razão. |
| fração em veículo | 3,0% | 6,3% | 0,48 | ±5 p.p. | O TS não tem veículo como entidade e conta ônibus/carro/bicicleta como "veículo"; o oficial conta só quem está dentro de um veículo. |
| refeições por Sim-dia | 2,90 | 1,86 | 1,56 | 0,5–2× | Contabilizações diferentes (o TS conta refeições do dia; o oficial conta entradas "Consumiu 1 alimento" no histórico). Dentro de um fator 2, ambos alimentam a população a um ritmo plausível. |
| salários por Sim-dia | 50,78 | 13,18 | 3,85 | 0,1–10× | Moedas e economias com escalas próprias: só sinal e ordem de grandeza são comparáveis. O fator 10 para cada lado cobre diferenças de unidade sem aceitar um fluxo desligado. |
| salário por refeição | 17,50 | 7,09 | 2,47 | 0,1–10× | Razão interna de cada modelo: testa se a proporção renda/consumo é da mesma ordem, sem depender da moeda. |
| conservação de dinheiro | deriva −29,36 R$ em 30 dias (tolerância 1.716,77) | `INVARIANTS OK` (oferta monetária exata) | – | obrigatório | O TS usa saldos Float32 (tolerância relativa 1e-5, a mesma de `test/money.test.ts`); o oficial compara o total com `Tuning.TotalMoney` exato em `CheckInvariants`. |
| saúde média (0–100) | 79,7 | 98,1 | −18,4 | ±25 pontos | Fórmulas diferentes (o TS envelhece/adoece em 30 dias; a fixture oficial é adulta e saudável). ±25 = um quarto da escala: pega colapso (perto de 0) sem exigir a mesma fórmula. |
| satisfação média (0–100) | 71,2 | 67,2 | +4,1 | ±25 pontos | Mesma lógica; o oficial cai com o congestionamento dos dias 5–7. |
| invariantes estruturais | hash de estado estável | `INVARIANTS OK` | – | obrigatório | Consistência interna (ids únicos, famílias, estoques, saldos). |

Um `FALHA` pede investigação, não prova bug por si só; `INCONCLUSIVO` não reprova
a execução, mas impede afirmar equivalência plena.

## 5. Métricas NÃO comparáveis

| Métrica | Por que não |
|---|---|
| População absoluta (10.106 × 47,6) | A fixture oficial é uma cidade montada com 48 cidadãos; o TS é uma cidade gerada de 10 mil. Só as *taxas* são comparáveis. |
| Dinheiro absoluto (R$ 171,7 mi) | Unidades, preços e escalas de cada modelo; o total não diz nada sobre o outro. |
| Geometria e fixtures | Malha gerada em grade × cidade de obras reais com lago, prédios, faixas e semáforos. Mesma semente não gera a mesma cidade. |
| Eventos de histórico por Sim-dia | O TS registra um subconjunto selecionado (~42 eventos/dia na cidade de 10 mil); o oficial soma o histórico por cidadão (~569/dia). Granularidades diferentes. |
| Veículos como entidades, filas, retenções, semáforos | O TS não modela entidades de veículo (limitação registrada no REPORT); o censo oficial mede 12,2% dos veículos em viagem e retenções de 65,7% em "Fila na faixa". |
| Divisão casa × trabalho | O censo oficial só imprime "parados (casa/trabalho/loja)"; a divisão só existe no TS. |
| Desemprego, PIB, aluguel, congestionamento, prefeitura | Não saem no censo oficial. |
| Hash de estado / sha256 do save | Formatos de cada motor; servem como impressão digital de reprodutibilidade interna, nunca entre motores. |

## 6. Como executar

```bash
# na raiz do experimento TS
node tools/compare_census.ts
node tools/compare_census.ts --days=7 --seed=42 --pop=10000
node tools/compare_census.ts --official-log=tmp/official_census_last.txt
```

- O oficial é procurado em `%TEMP%\indexcities-push` (ou `INDEXCITIES_CLONE`) e
  exige o SDK .NET 8+ (nesta máquina: 10.0.402, confirmado).
- Se o clone ou o SDK não existirem, a ferramenta imprime o censo TS e uma
  mensagem dizendo o que falta (inclusive o comando de clone), sem quebrar.
- Custo: ~5 s do lado TS (censo + amostragem densa) e ~3–5 min do lado oficial
  para 7 dias nesta máquina (varia com a carga); a rodada oficial é a parte lenta.
- A saída é determinística do lado TS; do oficial só o tempo de parede varia
  (o sha256 do save foi `3D660ECDDB737F28` nas duas rodadas e no
  `OFFICIAL_ENGINE_BASELINE.md`).

## 7. Saída real

Comando: `node tools/compare_census.ts` (padrões: 7 dias oficiais, semente 42,
10.000 Sims no TS).

```
=== Oráculo de equivalência: censo TS × censo oficial (headless C#) ===

TS      : node src/run.ts census --pop 10000 --years 1 --seed 42
Oficial : dotnet run -c Release --no-build -- census cycle --days=7 --seed=42

== Cenário (contexto, números absolutos não comparáveis) ==
TS      : cidade gerada, 10.000 Sims pedidos, 30 dias, 10.106 Sims vivos em média
Oficial : fixture cycle, 7 dias medidos (+2 de aquecimento), 47,6 Sims vivos em média

== Custo ==
métrica                               TS         Oficial  razão oficial/TS
------------------------  --------------  --------------  ----------------
ms por dia simulado                 20,4          22.110             1,1e3
ms por Sim-dia                    0,0020           464,8             2,3e5

== Distribuição de estados (% do tempo dos Sims) ==
categoria                 TS censo (10:00)  TS amostrado (10 min)  Oficial (2 s)    razão TS/oficial
------------------------  ----------------  --------------------  ------------  ------------------
parado (casa+trabalho)              100,0%                 96,1%         92,6%                1,04
  casa                               52,8%                 81,1%             –                   –
  trabalho                           47,2%                 14,9%             –                   –
andando                               0,0%                  0,9%          1,1%                0,79
em veículo                            0,0%                  3,0%          6,3%                0,48
TS amostrado: 2,3 s para 43.657.632 amostras Sim-minuto (sem mudar src/); o censo do TS só tira uma foto por dia, às 10:00.

== Fluxos por Sim-dia ==
métrica                               TS         Oficial  razão TS/oficial
------------------------  --------------  --------------  ----------------
refeições por Sim-dia               2,90            1,86              1,56
salários por Sim-dia               50,78           13,18              3,85
salário por refeição               17,50            7,09              2,47

== Índices de bem-estar (0–100) ==
métrica                               TS         Oficial  diferença TS−oficial
------------------------  --------------  --------------  ------------------
saúde média                         79,7            98,1               -18,4
satisfação média                    71,2            67,2                +4,1

== Invariantes e impressões digitais ==
dinheiro (TS, 30 d)  : 171.676.983,78 → 171.676.954,42 (deriva -29,36 R$)
invariantes oficial : INVARIANTS OK
hash de estado TS  : 2320100083
save oficial sha256 : 3D660ECDDB737F28

== Veredito ==
[OK]    conservação de dinheiro (TS): deriva R$ -29,36 em 30 dias (tolerância R$ 1.716,77 de 171.676.984)
[OK]    invariantes oficiais: INVARIANTS OK (inclui oferta monetária e saldos, CitySimulation.CheckInvariants)
[OK]    estado parados: TS 96,1% × oficial 92,6% → 3,5 p.p. (limite 5 p.p.)
[OK]    estado andando: TS 0,9% × oficial 1,1% → 0,2 p.p. (limite 5 p.p.)
[OK]    estado em veículo: TS 3,0% × oficial 6,3% → 3,3 p.p. (limite 5 p.p.)
[OK]    refeições por Sim-dia: TS 2,90 × oficial 1,86 → razão 1,56 (aceitável 0,5–2)
[OK]    salários por Sim-dia: TS 50,78 × oficial 13,18 → razão 3,85 (aceitável 0,1–10)
[OK]    salário por refeição: TS 17,50 × oficial 7,09 → razão 2,47 (aceitável 0,1–10)
[OK]    saúde média (0–100): TS 79,7 × oficial 98,1 → diferença -18,4 (limite ±25)
[OK]    satisfação média (0–100): TS 71,2 × oficial 67,2 → diferença +4,1 (limite ±25)
[OK]    custo por Sim-dia: oficial/TS = 2,3e5 (esperado ≥ 100: o oficial simula veículos, filas e semáforos)

Todas as checagens comparáveis passaram.
```

## 8. O que ficou inconclusivo e próxima pergunta

Inconclusivo:

- **Não há cenário comum.** O oficial só roda as fixtures do headless; o TS não
  carrega a fixture oficial. A comparação mede *formas de comportamento*, não a
  mesma cidade sob o mesmo estímulo.
- **Resposta causal ainda não é comparável.** O TS aplica intervenções (rua
  fechada, impostos), mas o censo oficial não expõe nenhum estímulo
  equivalente para medir a reação dos dois motores.
- **Horizonte longo não coberto.** O oficial mede 7 dias (demografia, mercado de
  trabalho e dinheiro são praticamente estáticos na fixture); o TS mede 30.
- **Divisão casa × trabalho, desemprego e mercado de trabalho** só existem no
  lado TS; o oficial não as imprime.
- **A saúde é a maior lacuna** (−18,4 pontos, perto do limite): as fórmulas não
  são as mesmas e a fixture oficial é adulta/saudável. O valor atual é
  compatível, mas não prova equivalência do subsistema de saúde.

Próxima pergunta técnica: **qual é o menor cenário comum que os dois motores
conseguem rodar com o mesmo estímulo**? O caminho mais curto é usar a fixture
`grid` do oficial (`census grid --rows=N --length=M --seed=S`) contra uma cidade
TS com malha e população equivalentes, e escolher um estímulo que os dois lados
já saibam aplicar (ex.: crescimento de moradias, `--growth` no oficial contra a
construção reativa do TS) para comparar a *reação*, não só a distribuição em
repouso.
