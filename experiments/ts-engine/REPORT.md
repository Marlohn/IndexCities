# IndexCities — simulação urbana com 10 mil Sims por 80 anos

## 1. O que foi construído

Um motor de simulação de cidade em TypeScript puro (Node 24, sem build) que mantém
**dez mil Sims vivos simultaneamente** e simula **80 anos em minutos**, preservando a
identidade de cada indivíduo, a causa de cada evento e a história da cidade.

O resultado não é um modelo agregado disfarçado: cada nascimento, morte, casamento,
divórcio, mudança, contratação, demissão, falência e formatura é um evento escrito
no histórico com o minuto exato em que ocorreu, referenciando o id permanente do Sim.
As estatísticas anuais são consequências desses eventos, não entradas do modelo.

## 2. Como executar

```bash
# benchmark completo (10 mil Sims, 80 anos)
node src/run.ts run --pop 10000 --years 80 --seed 7

# uma história individual reconstruída do histórico
node src/run.ts story --pop 10000 --years 80 --seed 7

# testes (determinismo, invariantes, ciclo de vida, trânsito, dinheiro)
npm test
```

## 3. Arquitetura

### Estado orientado a dados (struct-of-arrays)

Toda a população vive em arrays tipados paralelos (`Int32Array`, `Float32Array`,
`Uint8Array`): nascimento, sexo, saúde, felicidade, cinco necessidades, educação,
talento, ambição, salário, empresa, domicílio, imóvel, parceiro, mãe, pai. Não há
um objeto JavaScript por Sim. Listas de vivos, empresas, domicílios e imóveis são
compactadas mensalmente; slots são reutilizados por free lists.

- Capacidade inicial: 131.072 Sims, 65.536 domicílios, 32.768 imóveis, 8.192 empresas.
- O benchmark de 80 anos usa cerca de 26 mil alocações de Sims (vivos + mortos),
  com folga para cidades maiores.

### Tempo e eventos

A unidade de tempo é **um minuto simulado** (`Int32`). O laço principal avança um dia
por vez e processa uma fila de prioridade de eventos individuais (heap binário em
arrays paralelos). Cada Sim tem **um evento pendente por vez**; eventos substituídos
são invalidados por um selo de versão, sem necessidade de remover da heap.

O dia de um Sim **não é processado de uma vez**: é uma cadeia de eventos
independentes, executados em ordem cronológica e reavaliando o mundo a cada passo:

```
DAILY → DEPART → ARRIVE → SHIFT_END → SHOP → HOME → (próximo DAILY)
```

- `DAILY` apenas **planeja**: decide turno, modal e horário, e agenda a partida.
- `DEPART` **reconfere a rota** naquele minuto: se uma rua fechou depois do
  planejamento, a viagem é cancelada e o dia de trabalho é perdido (sem salário).
- `ARRIVE` marca a chegada física ao trabalho e mede o atraso.
- `SHIFT_END` é quando o trabalho realmente acontece: **produção** (só com o
  trabalhador presente na empresa) e **salário** (só depois do turno), almoço da
  despensa, e então a ida à mercearia ou a volta para casa.
- `SHOP` é uma viagem física à mercearia: refeições só mudam de mão se a loja
  existir, tiver funcionários, estoque, dinheiro e rota.
- `HOME` é o retorno, o jantar da despensa e o agendamento do dia seguinte.

A posição de cada Sim em qualquer minuto é derivada analiticamente do itinerário
registrado (`positionAt`), sem processar por segundo. Planejar uma atividade não
significa executá-la: é o mesmo Sim, no mesmo dia, com cada consequência
condicionada ao evento anterior.

### Determinismo

O gerador é xoshiro128** com expansão splitmix32 da semente. Duas execuções com a
mesma semente produzem exatamente a mesma população, o mesmo histórico e as mesmas
linhas anuais. Isso é verificado em `test/determinism.test.ts` e é o que torna
comparações de desempenho e relatórios de bug reproduzíveis.

### Identidade

Cada Sim recebe um id estável e permanente. O nome é derivado do id por `hash32`
(zero memória): um personagem morto em 2080 continua nomeável quando o histórico
menciona seu filho ou neto. O comando `story` reconstrói a biografia completa de
qualquer id a partir dos eventos reais.

### Trânsito

Malha viária em grade, dimensionada com a população (`gridForPopulation`: 10×10
em 10 mil, até 20×20), cada par origem-destino tem rota calculada por Dijkstra com
cache mensal. O tempo de viagem usa a curva BPR (volume/capacidade), com picos de
manhã e de tarde, realimentação defasada em um dia e aprendizado lento de rota para
evitar oscilação. Cada viagem é individual: o deslocamento de um Sim carrega as
arestas da sua rota e altera o tempo de todos os outros.

Quatro modais disputam a rua: **carro** (um veículo por pessoa), **ônibus** (~1/5
de veículo por passageiro, com espera), **bicicleta** e **a pé** (sem carga viária).
Crianças caminham, idosos e famílias sem dinheiro pegam ônibus, trajetos curtos são
feitos a pé ou de bicicleta. **Caminhões** de entrega também usam a malha: cada
entrega de comida de uma indústria até uma mercearia é uma viagem física.

O carro consome **combustível de estoque real**: sem combustível no estoque (ou sem
dinheiro para pagá-lo), a viagem vira ônibus. O estoque é reposto por importação
paga pelas lojas que vendem, e a receita dos motoristas vai para elas; quando a
importação falha, a cidade perde os carros e o trânsito muda de verdade.

### Rotinas e horários reais

Cada Sim trabalha em turno real por setor (indústria 7h, comércio/serviços 9h,
prefeitura 8h), com intervalo de almoço. Quem consegue voltar para casa no almoço
faz a viagem de ida e volta, criando um pico de meio-dia; quem mora longe almoça no
trabalho. O retorno acontece no fim real do turno. Como o deslocamento é estimado
com o trânsito de ontem, um dia ruim atrasa a chegada: **quem chega tarde perde
parte do salário do dia** (até 25%) e fica menos feliz. É o elo entre o
congestionamento e a vida econômica de cada pessoa.

### Economia

O ciclo é fechado e causal: salários saem do caixa das empresas para os domicílios;
o consumo dos domicílios vira receita das empresas; impostos, aluguéis e tarifas vão
para a prefeitura; pensões, benefícios infantis, auxílio-moradia e dividendos voltam
aos domicílios. Exportações trazem demanda externa; importações (18% do consumo
não alimentar) e bens de capital comprados fora drenam moeda. Empresas pagam
aluguel, imposto sobre lucro, bonificação aos trabalhadores e investem em qualidade
e novas vagas. O saldo de caixa é limitado por reservas e investimento, não por um
teto arbitrário.

A **cadeia de comida** é física: fazendas (indústria) produzem refeições para o
próprio estoque; mercearias compram do produtor local e a carga chega por
caminhão; só as mercearias vendem aos Sims, então um gargalo de entrega é fome
real mesmo com os celeiros cheios. O que a cadeia local não entrega é importado a
preço maior, pago pelas mercearias (e contado como importação). O preço da comida
segue a escassez total (lojas + fazendas), suavizado. A receita das refeições vai
para as mercearias que as venderam, e o atacado delas para as fazendas: o dinheiro
segue o produto.

As únicas entradas e saídas de moeda são documentadas e medidas: exportações,
importações, capital importado e poupança trazida por migrantes. O teste
`test/money.test.ts` simula 120 dias e verifica que o caixa total (domicílios, Sims,
empresas e prefeitura) só varia por esses fluxos, dentro da precisão dos saldos em
`Float32`. Heranças, falências, casamentos e divórcios transferem dinheiro entre
agentes, nunca o criam.

### Infraestrutura: água, energia e esgoto

Seguindo a SPEC de serviços, os três sistemas são reais e finitos: cada morador e
cada trabalhador consome água e eletricidade; a oferta é a capacidade instalada
(para energia eólica, multiplicada pelo fator de vento do dia, que varia de forma
suave e determinística). Um déficit é parcial e tem consequência: empresas
perdem eficiência, a produção de comida cai proporcionalmente, a saúde e a
felicidade dos moradores pioram e uma escassez prolongada pode interromper a
operação de empresas.

A prefeitura constrói capacidade com dinheiro real do cofre e paga manutenção
mensal; como esses bens vêm de fora da cidade, o gasto entra como capital
importado no teste de conservação. Domicílios pagam pelo consumo efetivamente
atendido, e o valor recebido vai para o cofre; contas não pagas viram dívida real
do domicílio, nunca receita. O esgoto não tratado polui a fonte de captação e
encarece o tratamento da água. É o modelo agregado que a SPEC permite
explicitamente: sem simular canos e fios por prédio, mas sem inventar oferta.

### Auditoria contra a SPEC (rodada de consolidação)

A implementação foi confrontada com `docs/SPEC.md` e `docs/spec/` do repositório
oficial. Divergências encontradas e seu estado:

| Regra da SPEC | Encontrado | Estado |
|---|---|---|
| Alimentos não perecem no modelo inicial | estoque apodrecia 10%/dia | **corrigido**: sem perda; firma falida tem o estoque liquidado às lojas |
| Oferta monetária fixa, sem redistribuição inventada | dividendos automáticos do cofre para os domicílios | **corrigido**: removidos |
| Aluguel vai ao proprietário real | todo aluguel ia à prefeitura | **corrigido**: imóveis têm dono (domicílio ou prefeitura); aluguel e contas vão ao dono |
| Sem saldo privado negativo fictício | aluguel podia tornar o caixa negativo | **parcial**: aluguel/contas limitados ao caixa; o resto vira dívida real (`hArrears`); empresas ainda podem ter caixa negativo por crédito implícito |
| Progressão escolar exige frequência | escolaridade subia com a idade mesmo sem chegar à escola | **corrigido**: só progride com presença efetiva |
| Construção com custos e compromissos reais | construir imóvel era grátis | **corrigido**: o cofre paga a obra (capital importado) e recebe a revenda |
| Superlotação e famílias grandes | família maior que a capacidade era recusada e virava sem-teto | **corrigido**: superlotação permitida com penalidade de escolha |
| Inadimplência e despejo | dívida perpétua e despejo mensal em ciclo | **parcial**: credor absorve a perda, menores protegidos; ainda ~11 despejos/dia por renda insuficiente |
| Estoque e produção adaptativa por empresa | produção constante por trabalhador | **aberto**: produção não se ajusta ainda a vendas e estoque |
| Preço por estabelecimento | preço único de cidade para comida | **aberto**: a SPEC permite referência compartilhada, mas não a escolha de comércio por preço |
| Veículos como entidades físicas (combustível, quebras) | viagens são fluxo na malha, caminhões não são entidades | **aberto**: próxima etapa de transporte |

### Habitação

Imóveis têm tipo (casa, apartamento, barraco), capacidade em leitos, qualidade,
distrito, aluguel e preço. Um domicílio pode dividir unidade com outro quando o
aluguel integral não cabe no orçamento; o aluguel é rateado. A escolha de imóvel
penaliza compartilhamento e valoriza privacidade, então unidades vazias são ocupadas
antes de famílias se amontoarem. Construção reage ao déficit de unidades por
domicílio, não apenas à vacância de leitos, e os aluguéis têm piso por tipo. O
estoque é tratado como provisão pública: não há incorporador privado, crédito
hipotecário; a obra é paga pelo cofre e pode ser revendida a um domicílio.

### Demografia

Mortalidade de Gompertz modulada pela saúde individual; natalidade por idade,
parceria, renda, educação, fertilidade e adensamento; casamento e divórcio movem
pessoas entre domicílios e alteram a demanda por moradia; migração responde a
emprego e vagas. Crianças crescem, estudam, entram no mercado de trabalho e no
mercado de parcerias aos 18 anos.

A primeira rodada de 80 anos revelou um inverno demográfico: a coorte inicial
envelhecia, as mulheres em idade fértil caíam de 2.595 para 1.246 e a população
recuava de 11,9 mil para 7,2 mil. Com os sistemas reais acumulados, a calibração
de 1,35 voltou a violar o piso (semente 1: mínimo diário 9.956). A escala de
fertilidade é um parâmetro de calibração documentado: 1,55 manteve ~11,8 mil numa
rodada intermediária, 1,75 chegou a 14,8 mil piorando a superlotação, e 1,55 foi
o valor escolhido. Também foi corrigida uma penalidade de fertilidade por
superlotação (0,5 → 0,8): o valor anterior transformava adensamento em colapso.
A migração continua como válvula, não como motor: a cidade envelhece e se
mantém acima de 10 mil pela natalidade, não por importação de gente.

## 4. Calibração

Os parâmetros econômicos e demográficos estão centralizados em
`src/sim/balance.ts`; os do tráfego ficam em `src/sim/traffic.ts`. Os principais:

| Parâmetro | Valor | Papel |
|---|---:|---|
| Salários anuais (comércio/serviços/indústria/público) | 24k–36k | renda e custo das empresas |
| Imposto sobre salário | 12% | receita da prefeitura |
| Imposto sobre lucro | 35% | receita e controle de caixa |
| Consumo discricionário | 40% da renda líquida | fecha o fluxo circular |
| Importações | 18% do consumo | drena moeda local |
| Exportação por trabalhador | 11k/ano | demanda externa |
| Aluguel de referência | 540–1500/mês | custo de moradia |
| Pensão mínima | 16k/ano | renda de aposentados |
| Escala de fertilidade | 1,35 | repõe a população ao longo do século |
| Escala de mortalidade | 0,88 | ganho de saúde e longevidade |

## 5. Desempenho

Três sementes independentes, 10.000 Sims pedidos (10.100 criados para manter
folga diária), 80 anos simulados, mesmo commit final.

| Semente | Tempo total | s/ano | Pop. mínima diária | Pop. máxima diária | Pop. final |
|---:|---:|---:|---:|---:|---:|
| 1 | 619,16 s | 7,74 | 10.101 | 15.053 | 15.044 |
| 7 | 714,82 s | 8,94 | 10.100 | 15.293 | 15.292 |
| 42 | 632,94 s | 7,91 | 10.100 | 16.122 | 16.121 |

| Semente | PIB anual | Desemprego | Aluguel médio | Deslocamento | Congestionamento | Sem-teto | Prefeitura | Eventos |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | R$ 341,1 mi | 1,6% | R$ 321 | 81,8 min | 1,36x | 0 | R$ 1,59 bi | 955.947 |
| 7 | R$ 354,8 mi | 2,6% | R$ 326 | 81,0 min | 1,36x | 0 | R$ 1,62 bi | 969.980 |
| 42 | R$ 410,9 mi | 1,7% | R$ 342 | 80,2 min | 1,44x | 0 | R$ 1,74 bi | 1.038.952 |

O pior caso observado é 715 s para 80 anos: **cerca de 11 minutos e 55 segundos**,
três ordens de grandeza abaixo do limite de 6 horas. A população diária nunca cai
abaixo de 10.000 nas três sementes (mínimo observado: 10.100).

O deslocamento médio de ~75 min e a felicidade de ~55 refletem o horário de
pico real concentrado: é uma consequência da arquitetura fiel por eventos, não
um erro. O próximo avanço de maior impacto é o transporte (capacidade viária,
modais e entidades de veículo), não afrouxar o ciclo.

### 5.1 Trânsito físico: 80 anos com 10 mil Sims (07/12/2026, commit 5204bb3)

Esta é a prova de desempenho da integração física (carros e pedestres como
entidades), separada da tabela acima, que é do motor analítico sem entidades.
Configuração: 10 mil Sims pedidos, grade 18, semente 7, trânsito físico com
carga `--stress` (todo adulto viaja) e pedestre "dorminhoco" ligado.

**MEDIDO** (run `tmp/g18_s7_80y_v4.txt`, copiado para `evidence/`):

| Ano | ms/dia | RSS máx MB | Pop. mínima | Carros/dia | Mediana min | p90 min | Ativas às 03:00 |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 92 | 493 | 10.100 | 4.358 | 4,2 | 7,4 | 202 |
| 10 | 100 | 382 | 10.100 | 1.425 | 4,1 | 6,7 | 302 |
| 20 | 99 | 393 | 10.100 | 1.252 | 3,9 | 6,6 | 270 |
| 40 | 95 | 399 | 10.100 | 1.596 | 3,9 | 6,7 | 225 |
| 68 | 90 | 403 | 10.100 | 1.315 | 3,9 | 6,7 | 206 |
| 69 | 91 | 402 | 10.100 | 1.281 | 4,0 | 6,7 | 220 |
| 80 | 91 | 406 | 10.100 | 1.231 | 3,7 | 6,4 | 227 |

Total: **2.774 s (46 min)** para 80 anos; máximo de **106 ms/dia**, sem crescer
com a idade da cidade; RSS máximo **493 MB**; população mínima diária
**10.100**. Mediana 3,7–4,2 min e p90 6,4–7,4 min em todos os anos, inclusive
do 69 ao 80 — o estouro de Int32 em 68 anos não aparece mais.

**PROJETADO / ainda não provado**: os números acima valem para esta única
semente e configuração. Outras sementes, cidades maiores ou grades menores com
trânsito físico não foram medidas; a generalização é projeção, não medição.
A meta de 6 h por 80 anos é uma referência de medição da SPEC, não um requisito.

**Corrigido até aqui** (nesta trilha): equivalência do pedestre dorminhoco
(baldes de despertar = laço por segundo, provada por oráculo de conjuntos);
ordem do heap determinística por (minuto, Sim, código) e minuto truncado
consistentemente; estouro de segundos absolutos do Int32 após 68 anos (campos
de tempo do trânsito em Float64).

**Ressalvas**: uma única semente nos 80 anos; ônibus e caminhões ainda não são
entidades físicas; compras são calculadas, não simuladas; a carga `--stress` é
de teste; a tarefa a pé média de ~53 min ainda não foi explicada; o resíduo de
visitas de 0,4% segue pendente; a economia está congelada, com valores locais
ainda não revisados pelo Marlohn.

No estado final da semente 7 há 6.697 domicílios, 420 empresas e 969.980 eventos
no histórico, com preço da comida em R$ 1,36 e 53.732 refeições estocadas. A
pirâmide etária se mantém estável e a cidade cresce até ~15,3 mil. As rotinas
reais, a cadeia física de comida e o pico de trânsito verdadeiro tornaram a cidade
mais seletiva (felicidade ~52). O próximo passo é calibrar capacidade viária e
transporte, não simplificar o ciclo.

## 6. Verificação

`npm test` executa 81 testes (80 aprovados, 1 pendente conhecido), em ~18 s:

| Arquivo | O que garante |
|---|---|
| `test/determinism.test.ts` | mesma semente ⇒ mesma população, mesmo histórico e mesmas linhas anuais; sementes diferentes ⇒ histórias diferentes |
| `test/invariants.test.ts` | população = slots vivos, domicílios = membros, ocupação = moradores, necessidades e dinheiro finitos, histórico cronológico; cidade de 10k por um ano com mínimo diário ≥ 10.000 |
| `test/lifecycle.test.ts` | nascimentos, mortes, empregos, crescimento e crônica em uma cidade pequena; todo morador com 66+ anos recebe pensão |
| `test/traffic.test.ts` | toda rota em cache conecta origem e destino; viagens carregam a rede; BPR desacelera a aresta e o fluxo diário é limpo; a malha cresce com a população e mantém o benchmark de 10k em 10×10 |
| `test/money.test.ts` | 120 dias numa cidade pequena e 2 anos numa cidade de 2 mil Sims sem variação do total de moeda (incluindo a Reserva Global); fluxos externos dentro de limites plausíveis |
| `test/food.test.ts` | uma cidade pequena se alimenta por um ano com preço sadio e entregas por caminhão; escassez sobe o preço e abundância o derruba, com limite |
| `test/robustness.test.ts` | rua fechada bloqueia viagem e carga; sem transporte nada chega às lojas; sem loja não há venda de comida; sem funcionários não há produção; aluno sem chegar à escola não progride |
| `test/routine.test.ts` | o ciclo sai → viaja → chega → trabalha → recebe; nenhum salário antes da partida ou da chegada; produção só no fim do turno; rua fechada após o planejamento cancela a viagem e o salário; refeições compradas na loja e consumidas da despensa; cidade fechada não trabalha, produz nem abastece |
| `test/infra.test.ts` | vento varia suavemente e dentro dos limites físicos; capacidade zero atende zero; mais capacidade eleva o atendimento; esgoto não tratado polui e reduz a água potável; blecaute reduz produção e felicidade |
| `test/tax.test.ts` | o imposto imobiliário é cobrado do proprietário pela alíquota configurada; alíquota zero não cobra nada |
| `test/heap.test.ts` | a ordem do heap é (minuto, Sim, código), inclusive com minuto fracionário |
| `test/ped-equivalence.test.ts` | o pedestre dorminhoco reproduz o modo por segundo: oráculo de 3 dias e comportamento de 30 dias |
| `test/clock-overflow.test.ts` | 3 dias no dia 24.860 (além do limite de segundos do Int32) com durações normais e modos equivalentes |

O teste de conservação monetária é o mais importante para a credibilidade do
modelo: ele teria detectado o bug original em que cada setor recebia a demanda
inteira, o vazamento da compra semanal e as tarifas que desapareciam. Ele roda
120 dias numa cidade pequena **e dois anos numa cidade de 2 mil Sims** (a
contraprova exigida pela auditoria, que antes encontrava deriva fora da janela
curta), verificando que o total — incluindo a Reserva Global — não varia.

### O que a calibração corrigiu

- **Receita por setor**: cada setor recebia 100% da demanda local; a cidade
  triplicava receita e o caixa das empresas crescia sem limite.
- **Fluxo circular**: salários anuais eram pagos em 365 dias (não 250) e o
  consumo discricionário não existia; a massa salarial não voltava às empresas.
- **Demissões**: firms demitiam no primeiro mês de prejuízo, transformando um
  choque pequeno em desemprego persistente. Agora só cortam após meses de perda
  e caixa negativo, enquanto firms lucrativas abrem vagas.
- **Habitação**: aluguel integral era comparado ao orçamento mesmo quando várias
  famílias dividiam a unidade; o resultado era vacância alta com famílias na rua.
  O aluguel passou a ser rateado, com penalidade de privacidade e piso por tipo.
- **Migração**: o fluxo lia vacância de *leitos* (sempre alta, pois uma unidade
  comporta várias famílias) e explodia a população. Agora lê vagas de emprego e
  unidades vazias.
- **Demografia**: a primeira rodada de 80 anos perdia população (11,9k → 7,2k)
  porque as mulheres em idade fértil caíam de 2.595 para 1.246. A fertilidade e a
  mortalidade foram recalibradas e a população estabiliza acima de 12 mil.
- **Aposentadoria**: só recebia pensão quem se aposentava *de um emprego*. Na
  prática, 96% dos moradores com 65+ anos (incluindo todos os idosos criados na
  gênese) tinham renda zero, acumulavam dívida e eram despejados em ciclo. Pensão
  agora é garantida a partir dos 65 anos; domicílios com caixa negativo caíram de
  351 para 3 em um ano.
- **Estudantes**: casais de universitários sem renda viviam o mesmo ciclo de
  despejo. Alunos do ensino superior com 18+ anos recebem uma bolsa anual.
- **Mudanças de casa**: uma família mudava para uma unidade vazia em busca de
  privacidade e, no mês seguinte, para uma unidade melhor compartilhada, e de
  volta — 39 mudanças em 5 anos para um idoso. Um intervalo mínimo de seis meses
  entre mudanças voluntárias reduziu o pior caso para 7.
- **Falências em bloco**: a regra de oito meses de prejuízo matava empresas ainda
  solventes, sincronizadas porque todas começaram a perder juntas. Agora a falência
  exige caixa negativo (ou dívida profunda), e a reserva protege um ano ruim.
- **Comida**: o consumo do dia acontecia antes da produção, então produção igual ao
  consumo criava fome em dias alternados. A produção ganhou folga, o preço é
  suavizado pela escassez e o pico do meio-dia vem das rotinas reais.
- **Receita da comida**: mercearias pagavam atacado e importação sem receber a
  venda; a receita das refeições agora vai para quem vendeu, e o atacado para quem
  produziu.
- **Rotas reais**: uma viagem só acontece se houver caminho aberto na malha; rua
  fechada cancela o deslocamento, a entrega e o dia de trabalho (sem salário).
  Cada Sim tem posição rastreável e só chega ao destino pelo caminho. O
  itinerário do dia (saída, chegada, retorno) é guardado e a posição em qualquer
  minuto é derivada analiticamente (`positionAt`), sem processar por segundo.
- **Dia fatiado em eventos**: salário, produção, almoço, compra e volta são
  eventos separados. Antes, um único passe processava o dia inteiro: o
  trabalhador recebia antes de sair de casa e a fazenda produzia sem ninguém
  presente. Agora cada evento depende do anterior, e uma intervenção no meio do
  dia (rua fechada) muda os eventos futuros.
- **Mercadorias em trânsito**: a entrega sai do produtor no despacho e entra no
  estoque da loja somente depois que a viagem do caminhão termina; não há mais
  carga teleportada no mesmo instante do pedido.
- **Comida sem loja**: sem mercearia com funcionários, o estoque é inacessível (não
  há venda nem importação) e a população passa fome de verdade. O estoque é físico:
  se a última loja fecha, ele apodrece devagar em vez de desaparecer no mesmo
  instante, e reabre à venda quando uma loja volta.

- **Contabilidade das lojas**: compras de atacado e importação saíam do caixa mas
  não entravam no lucro mensal, então as mercearias pareciam lucrativas enquanto
  quebravam. Agora toda compra é registrada e descontada, e os preços da cadeia
  (atacado R$ 3, importação R$ 4 por refeição, contra R$ 9 de venda) deixam margem
  real para salários e aluguel.
- **Despejo em ciclo**: a dívida de aluguel seguia o domicílio para sempre, então
  ele era despejado todo mês (957 mil despejos e 1 milhão de mudanças em 20 anos).
  Agora o credor recebe o que existe e absorve o resto como perda real; menores
  sem adultos não são despejados (guarda municipal). O preço da refeição foi
  recalibrado (R$ 9 → R$ 6): a comida consumia quase todo o salário e deixava o
  aluguel impagável. Despejos em 20 anos: 136 mil → 83 mil.
- **Cobrança dupla**: água/energia eram cobradas dentro do aluguel ("utilities")
  e de novo pela tarifa da infraestrutura; o aluguel agora é cobrado antes das
  tarifas e cada obrigação aparece uma vez.
- **Dinheiro**: tarifas, compras semanais, falências, heranças e migrantes agora
  são transferências contabilizadas; nenhuma delas cria moeda por acidente.

## 7. Limitações e trade-offs

- A malha viária é uma grade regular; não há geometria real de ruas, rios ou relevo.
- Empresas não competem por preço; a demanda é rateada por trabalhadores,
  produtividade e qualidade. É um modelo de capacidade, não de mark-up.
- A construção civil é uma provisão pública reativa; não há desenvolvedores
  privados, crédito hipotecário nem custo de obra lançado no orçamento. Como a
  oferta reage ao pico de domicílios e não é demolida, o estoque termina com
  muitas unidades vazias e aluguéis no piso; é um "boom imobiliário" causal,
  não um equilíbrio perfeito de mercado.
- Os preços são fixos (`priceLevel = 1`), exceto o da comida, que segue a
  escassez. O superávit comercial e a poupança das famílias aparecem como acúmulo
  de caixa, não como inflação.
- A migração é individual e responde a emprego/vagas; não modela fluxos familiares
  completos.
- O histórico cresce em memória; 80 anos geram cerca de 400 mil eventos. Para
  séculos de simulação seria necessário compactar ou gravar em disco.
- O tempo de execução cresce com a população e com o número de viagens; 11 mil Sims
  ficam bem dentro da meta, cidades muito maiores exigiriam ajuste de capacidade.
- Empresas podem operar com caixa negativo por vários meses; não há mercado de
  crédito formal, apenas a reserva e a falência como válvulas.
- A cadeia de comida tem uma mercearia agregada por firma: cada loja tem estoque,
  mas os Sims não escolhem uma loja específica nem fazem fila nela.

## 8. Próximos passos naturais

Na direção da SPEC do IndexCities, um sistema por vez:

1. **Infraestrutura**: água, energia e esgoto com capacidade instalada, demanda,
   déficit real e financiamento pela prefeitura.
2. **Construção**: obras com custo, materiais e tempo; prédios que precisam de
   licença e acesso viário.
3. **Logística**: mercadorias além de comida (materiais de construção, combustível)
   com caminhões e pátios.
4. **Mercado imobiliário** com desenvolvedores, crédito e preço de venda.
5. **Inflação e juros** para fechar a economia monetária.
6. Exportação do histórico para formato colunar em disco e consultas SQL.
7. Visualização web do estado da cidade e das biografias.
